import test from "node:test";
import assert from "node:assert/strict";
import { powerFromSpeed, standardAtmosphere } from "../physics.js";
import { buildRide, estimatePower, parseGpx, routeFromProfile, simulateRoute } from "../route.js";

const rider = { maxKmh: 60, riderMassKg: 75, bikeMassKg: 9, cda: 0.32, crr: 0.004, etaPercent: 3 };
const START = Date.UTC(2024, 0, 1) / 1000;

/** Azar repetible, con distribución normal. */
function noise(seed) {
  let s = seed;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

/**
 * Entrenamiento inventado, un punto por segundo, con potencia conocida:
 * 10 km llanos a 180 W, 8 km al 7 % a 260 W, 8 km de bajada sin pedalear
 * (frenando a 55 km/h) y 10 km llanos a 200 W.
 */
function training({ gps = 0, alt = 0, stopAt = null, power = false } = {}) {
  const parts = [[10000, 0, 180], [8000, 7, 260], [8000, -7, 0], [10000, 0, 200]];
  const g = noise(7);
  const points = [];
  let [x, v, ele, t, joules, moving] = [0, 0, 200, 0, 0, 0];
  let [ex, ey, ea] = [0, 0, 0];
  const add = (w) => {
    // El error del GPS y del altímetro cambia despacio, no salta en cada punto.
    ex = 0.95 * ex + 0.31 * gps * g();
    ey = 0.95 * ey + 0.31 * gps * g();
    ea = 0.98 * ea + 0.2 * alt * g();
    points.push({ lat: (x + ex) / 111195, lon: ey / 111195, ele: ele + ea, time: START + t, ...(power && { power: w }) });
  };
  let end = 0;
  for (const [length, grade, w] of parts) {
    end += length;
    while (x < end) {
      add(w);
      for (let k = 0; k < 10; k++) {
        const f = powerFromSpeed({ ...rider, gradePercent: grade, rho: standardAtmosphere(ele).rho, windHeadKmh: 0, vKmh: Math.max(v, 0.5) * 3.6 });
        v += (0.1 * ((w * 0.97) / Math.max(v, 0.5) - f.Froll - f.Fgrav - f.Faero)) / 84;
        v = Math.min(v, 55 / 3.6);
        x += v * 0.1;
        ele += v * 0.1 * Math.sin(Math.atan(grade / 100));
      }
      t += 1;
      moving += 1;
      joules += w;
      if (stopAt && x > stopAt.x && !stopAt.done) {
        stopAt.done = true;
        v = 0;
        if (stopAt.recording) for (let k = 0; k < stopAt.seconds; k++, t++) add(0);
        else t += stopAt.seconds;
      }
    }
  }
  return { points, meanW: joules / moving, moving };
}

const solve = (made) => {
  const ride = buildRide({ name: "x", points: made.points });
  assert.ok(ride.ok, ride.error);
  return { ride, ...estimatePower(ride, rider) };
};
const near = (value, target, tolerance, what) =>
  assert.ok(Math.abs(value - target) <= tolerance, `${what}: ${value.toFixed(1)}, se esperaba ${target.toFixed(1)}`);

test("la potencia constante coincide con la de «Planear ruta»", () => {
  const ele = [100];
  for (const [m, grade] of [[8000, 0.5], [6000, 6], [6000, -7], [5000, -1], [4000, 9], [4000, -9]]) {
    for (let i = 0; i < m / 20; i++) ele.push(ele.at(-1) + 0.2 * grade + Math.sin(i / 9) * 0.3);
  }
  const route = routeFromProfile("x", 20, ele);
  for (const powerW of [70, 145, 320]) {
    for (const change of [{}, { riderMassKg: 95 }, { cda: 0.24 }]) {
      const who = { ...rider, ...change };
      const { time } = simulateRoute(route, { ...who, powerW });
      near(estimatePower({ ...route, time }, who).constantW, powerW, powerW * 0.003, "potencia");
    }
  }
});

test("un tiempo imposible no da potencia constante, y una velocidad máxima imposible avisa", () => {
  const route = routeFromProfile("x", 20, Array.from({ length: 501 }, (_, i) => i * 2));
  const time = route.ele.map((_, i) => i);
  assert.equal(estimatePower({ ...route, time }, rider).constantW, null);
  assert.match(estimatePower({ ...route, time }, { ...rider, maxKmh: 0 }).error, /velocidad máxima/);
});

test("recupera la potencia media y la del puerto", () => {
  const made = training();
  const r = solve(made);
  near(r.powerW, made.meanW, made.meanW * 0.02, "media");
  assert.equal(r.climbs.length, 1);
  near(r.climbs[0].powerW, 260, 5, "puerto");
  near(r.climbs[0].wkg, 260 / 75, 0.07, "W/kg");
});

test("aguanta el ruido del GPS y del altímetro", () => {
  const made = training({ gps: 3, alt: 2 });
  const r = solve(made);
  near(r.powerW, made.meanW, made.meanW * 0.05, "media");
  near(r.climbs[0].powerW, 260, 8, "puerto");
});

for (const recording of [false, true]) {
  test(`una parada no cuenta (${recording ? "grabando parado" : "con pausa"})`, () => {
    for (const x of [5000, 14000]) {
      const made = training({ gps: 2, stopAt: { x, seconds: 1200, recording } });
      const r = solve(made);
      near(r.timeSeconds, made.moving, 60, "tiempo en movimiento");
      near(r.powerW, made.meanW, made.meanW * 0.05, "media");
      near(r.climbs[0].powerW, 260, 10, "puerto");
    }
  });
}

test("cuenta los relanzamientos después de cada frenazo", () => {
  // Llano a 220 W, frenando hasta 12 km/h cada 700 m, como en una carretera con cruces.
  const points = [];
  let [x, v, joules, next] = [0, 5, 0, 700];
  let braking = false;
  for (let k = 0; k <= 30000; k++) {
    if (k % 10 === 0) points.push({ lat: x / 111195, lon: 0, ele: 50, time: START + k / 10 });
    if (x > next) [braking, next] = [true, next + 700];
    const w = braking ? 0 : 220;
    const f = powerFromSpeed({ ...rider, gradePercent: 0, rho: standardAtmosphere(50).rho, windHeadKmh: 0, vKmh: v * 3.6 });
    v += (0.1 * ((w * 0.97) / v - f.Froll - f.Faero)) / 84 - (braking ? 0.15 : 0);
    if (v < 12 / 3.6) braking = false;
    x += v * 0.1;
    joules += w * 0.1;
  }
  const r = solve({ points });
  near(r.powerW, joules / 3000, (joules / 3000) * 0.12, "media");
});

test("dar la vuelta en seco no se toma por una parada", () => {
  const points = [];
  for (let t = 0; t <= 1000; t++) points.push({ lat: ((t < 500 ? t : 1000 - t) * 6) / 111195, lon: 0, ele: 100, time: START + t });
  near(buildRide({ name: "x", points }).time.at(-1), 1000, 3, "tiempo");
});

test("más peso exige más vatios en el puerto", () => {
  const { points } = training();
  const ride = buildRide({ name: "x", points });
  const heavy = estimatePower(ride, { ...rider, riderMassKg: 85 });
  assert.ok(heavy.climbs[0].powerW > estimatePower(ride, rider).climbs[0].powerW + 20);
});

test("lee la hora y los vatios del GPX, y una ruta sin horas da un aviso", () => {
  const gpx = (extra) =>
    `<gpx><trk><name>x</name><trkseg>${Array.from({ length: 200 }, (_, i) => `<trkpt lat="${i / 10000}" lon="0"><ele>10</ele>${extra(i)}</trkpt>`).join("")}</trkseg></trk></gpx>`;
  const ride = buildRide(
    parseGpx(gpx((i) => `<time>${new Date((START + i * 2) * 1000).toISOString()}</time><extensions><power>210</power></extensions>`)),
  );
  assert.equal(ride.measuredW, 210);
  assert.equal(ride.time.at(-1), 398);
  assert.match(buildRide(parseGpx(gpx(() => ""))).error, /no trae la hora/);
});
