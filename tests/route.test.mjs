import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { buildRoute, findClimbs, parseGpx, routeFromProfile, simulateRoute } from "../route.js";
import { climbFromPower, speedFromPower } from "../physics.js";

const rider = { riderMassKg: 75, bikeMassKg: 9, cda: 0.32, crr: 0.005, etaPercent: 3, powerW: 200, maxKmh: 60 };
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} no está a ${tol} de ${b}`);
/** Perfil a partir de tramos [metros, pendiente %]. */
function profile(...parts) {
  const ele = [100];
  for (const [m, grade] of parts) for (let i = 0; i < m / 20; i++) ele.push(ele.at(-1) + 0.2 * grade);
  return routeFromProfile("x", 20, ele);
}
const gpx = (body) => `<?xml version="1.0"?><gpx><trk><name>Jaizkibel &amp; vuelta</name><trkseg>${body}</trkseg></trk></gpx>`;

test("lee un GPX: nombre, puntos y altitud", () => {
  const r = parseGpx(gpx('<trkpt lat="43.1" lon="-2"><ele>12.5</ele></trkpt><trkpt lon="-2" lat="43.2"><ele>20</ele></trkpt>'));
  assert.equal(r.name, "Jaizkibel & vuelta");
  assert.deepEqual(r.points, [{ lat: 43.1, lon: -2, ele: 12.5 }, { lat: 43.2, lon: -2, ele: 20 }]);
});

test("acepta rutas rtept y prefijos de espacio de nombres", () => {
  const r = parseGpx('<g:gpx><g:rte><g:rtept lat="1" lon="1"><g:ele>1</g:ele></g:rtept><g:rtept lat="1" lon="2"><g:ele>1</g:ele></g:rtept></g:rte></g:gpx>');
  assert.equal(r.points.length, 2);
});

test("rechaza lo que no sirve con un mensaje claro", () => {
  assert.match(parseGpx("hola").error, /no es un GPX/);
  assert.match(parseGpx(gpx("")).error, /ningún recorrido/);
  assert.match(parseGpx(gpx('<trkpt lat="1" lon="1"/><trkpt lat="1" lon="2"/>')).error, /altitud/);
});

test("mide distancia y desnivel aunque falten altitudes y haya puntos repetidos", () => {
  // 0,1° de latitud = 11,12 km
  const points = [
    { lat: 43, lon: -2, ele: 0 }, { lat: 43, lon: -2, ele: 0 },
    { lat: 43.05, lon: -2, ele: null }, { lat: 43.1, lon: -2, ele: 500 },
  ];
  const r = buildRoute({ name: "x", points });
  near(r.distanceM, 11119, 5);
  near(r.gain, 500, 0.5);
  near(r.ele[Math.round(r.ele.length / 2)], 250, 1);
  assert.equal(r.xy.length, r.ele.length);
  assert.deepEqual(r.xy[0], [0, 0]);
  near(r.xy.at(-1)[1], 11119, 5);
});

test("la planta conserva la forma y cruza el meridiano 180", () => {
  const points = [{ lat: 0, lon: 179.99, ele: 0 }, { lat: 0, lon: -179.99, ele: 0 }, { lat: 0.02, lon: -179.99, ele: 0 }];
  const [x, y] = buildRoute({ name: "x", points }).xy.at(-1);
  near(x, 2224, 3);
  near(y, 2224, 3);
});

test("el ruido de altitud no se cuenta como desnivel", () => {
  const points = Array.from({ length: 1000 }, (_, i) => ({ lat: 43 + i * 1e-4, lon: -2, ele: 50 + (i % 2) }));
  assert.equal(buildRoute({ name: "x", points }).gain, 0);
});

test("en llano y en puerto largo coincide con la calculadora", () => {
  const flat = simulateRoute(profile([100000, 0]), rider);
  const v = speedFromPower({ ...rider, gradePercent: 0, windHeadKmh: 0, altitudeM: 100 }).vKmh;
  near(flat.vKmh, v, 0.05);
  const climb = simulateRoute(profile([10000, 8]), rider);
  const ref = climbFromPower({ ...rider, distanceKm: 10, elevationM: 800, windHeadKmh: 0, altitudeM: 500 });
  near(climb.timeSeconds, ref.timeSeconds, ref.timeSeconds * 0.003);
});

test("la bajada respeta la velocidad máxima", () => {
  const r = simulateRoute(profile([10000, -8]), rider);
  assert.ok(Math.max(...r.speed) <= 60 + 1e-9);
  assert.ok(r.brakingS > 500);
});

test("más potencia, menos peso, CdA o Crr: menos tiempo", () => {
  const route = profile([5000, 0], [5000, 6], [5000, -6], [5000, 1]);
  const base = simulateRoute(route, rider).timeSeconds;
  for (const change of [{ powerW: 230 }, { riderMassKg: 70 }, { cda: 0.28 }, { crr: 0.003 }]) {
    assert.ok(simulateRoute(route, { ...rider, ...change }).timeSeconds < base, JSON.stringify(change));
  }
});

test("una rampa brutal con poca potencia termina y da valores finitos", () => {
  const r = simulateRoute(profile([500, 30]), { ...rider, powerW: 30 });
  assert.ok(r.ok && Number.isFinite(r.timeSeconds));
});

test("parámetros imposibles dan error, no un tiempo", () => {
  for (const bad of [{ powerW: null }, { riderMassKg: 0 }, { cda: 5 }, { crr: 1 }, { maxKmh: 0 }]) {
    assert.equal(simulateRoute(profile([1000, 0]), { ...rider, ...bad }).ok, false, JSON.stringify(bad));
  }
});

test("detecta los puertos y no parte uno por un descanso corto", () => {
  const climbs = findClimbs(profile([5000, 0], [3000, 7], [500, 0], [3000, 7], [6000, -7], [2000, 1], [2000, 5], [3000, 0]));
  assert.equal(climbs.length, 2);
  near(climbs[0].start * 20, 5000, 20);
  near(climbs[0].lengthM, 6500, 20);
  near(climbs[0].gainM, 420, 1);
  near(climbs[1].gainM, 100, 1);
});

test("el service worker guarda todos los archivos de la app", () => {
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const assets = [...sw.matchAll(/"\.\/([\w./-]+)"/g)].map((m) => m[1]);
  for (const file of assets) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  for (const file of ["index.html", "styles.css", "app.js", "relief.js", "route.js", "physics.js", "manifest.json"]) assert.ok(assets.includes(file), file);
});
