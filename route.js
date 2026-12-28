/**
 * De un GPX a un tiempo estimado. Sin DOM: se prueba con node --test.
 *
 *   parseGpx      texto → puntos (lat, lon, altitud)
 *   buildRoute    puntos → perfil cada 20 m con la altitud suavizada
 *   findClimbs    perfil → puertos
 *   simulateRoute perfil + ciclista → tiempo, avanzando paso a paso
 *   buildRide     puntos con hora → perfil con el tiempo en movimiento
 *   estimatePower entrenamiento + ciclista → potencia media y de cada puerto
 *
 * Las fuerzas (rodadura, gravedad, aire) y la densidad del aire salen de
 * physics.js, el mismo módulo de la calculadora de ciclismo.
 */
import { powerFromSpeed, standardAtmosphere } from "./physics.js";

export const STEP_M = 20;
const EARTH_M = 6371008.8;
const SMOOTH_HALF = 3; // ±60 m, en dos pasadas
const MAX_KM = 1000;
const GAIN_THRESHOLD_M = 3;
const MAX_GRADE = 30;
const DT = 0.5;
const MAX_POWER_W = 2000;

const fail = (error) => ({ ok: false, error });

function pointsIn(xml, tag) {
  const re = new RegExp(
    `<(?:\\w+:)?${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}\\s*>)`,
    "g",
  );
  const points = [];
  for (const [, attrs, body = ""] of xml.matchAll(re)) {
    const lat = Number(/\blat\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1] ?? NaN);
    const lon = Number(/\blon\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1] ?? NaN);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) continue;
    const text = /<(?:\w+:)?ele\s*>\s*([^<]+?)\s*</.exec(body)?.[1];
    const ele = text == null ? NaN : Number(text);
    const point = { lat, lon, ele: Number.isFinite(ele) ? ele : null };
    // Hora y vatios solo vienen en los entrenamientos.
    const time = Date.parse(/<(?:\w+:)?time\s*>\s*([^<]+?)\s*</.exec(body)?.[1]);
    if (Number.isFinite(time)) point.time = time / 1000;
    const power = /<(?:\w+:)?(?:power|PowerInWatts)\s*>\s*(\d+(?:\.\d+)?)\s*</.exec(body)?.[1];
    if (power != null) point.power = Number(power);
    points.push(point);
  }
  return points;
}

function decodeXml(text) {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(text);
  if (cdata) return cdata[1].trim();
  const named = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
  return text
    .replace(/&(?:#x([\da-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (all, hex, dec, name) => {
      if (name) return named[name.toLowerCase()];
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .trim();
}

export function parseGpx(source) {
  const xml = String(source ?? "").replace(/<!--[\s\S]*?-->/g, "");
  if (!/<(?:\w+:)?gpx\b/i.test(xml)) {
    return fail("Este archivo no es un GPX. En Strava, usa «Exportar GPX».");
  }
  let points = pointsIn(xml, "trkpt");
  if (points.length < 2) points = pointsIn(xml, "rtept");
  if (points.length < 2) return fail("El GPX no contiene ningún recorrido.");
  if (!points.some((point) => point.ele != null)) {
    return fail("El GPX no trae altitud, y sin ella no se pueden calcular las subidas.");
  }
  const block = /<(?:\w+:)?(trk|rte)\s*>([\s\S]*?)<(?:\w+:)?(?:trkseg|trkpt|rtept)\b/.exec(xml)?.[2];
  const name = /<(?:\w+:)?name\s*>([\s\S]*?)<\/(?:\w+:)?name\s*>/.exec(block ?? xml)?.[1];
  return { ok: true, name: (name && decodeXml(name).slice(0, 120)) || "Ruta", points };
}

export function haversineM(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Media móvil. En los extremos la ventana se encoge para no mover el inicio ni el final. */
function smooth(values) {
  return values.map((_, i) => {
    const half = Math.min(SMOOTH_HALF, i, values.length - 1 - i);
    let sum = 0;
    for (let j = i - half; j <= i + half; j++) sum += values[j];
    return sum / (2 * half + 1);
  });
}

/** Suma de subidas y bajadas, ignorando oscilaciones menores de 3 m. */
function gainAndLoss(ele) {
  let gain = 0;
  let loss = 0;
  let ref = ele[0];
  let extreme = ele[0];
  let direction = 0;
  for (const e of ele) {
    if (direction === 0) {
      if (Math.abs(e - ref) >= GAIN_THRESHOLD_M) {
        direction = Math.sign(e - ref);
        extreme = e;
      }
    } else if ((e - extreme) * direction >= 0) {
      extreme = e;
    } else if (Math.abs(e - extreme) >= GAIN_THRESHOLD_M) {
      if (direction > 0) gain += extreme - ref;
      else loss += ref - extreme;
      ref = extreme;
      extreme = e;
      direction = -direction;
    }
  }
  if (direction > 0) gain += extreme - ref;
  if (direction < 0) loss += ref - extreme;
  return { gain, loss };
}

/**
 * Perfil listo para calcular: `ele[i]` es la altitud en el metro `i · stepM`.
 * `xy[i]` es ese mismo punto en planta: metros al este y al norte de la salida.
 */
export function routeFromProfile(name, stepM, ele, xy = null) {
  return { ok: true, name, stepM, ele, xy, distanceM: stepM * (ele.length - 1), ...gainAndLoss(ele) };
}

export function buildRoute({ name, points }) {
  // Distancia acumulada, sin puntos repetidos y rellenando altitudes que falten.
  const dist = [0];
  const raw = [points[0].ele];
  const plan = [[0, 0]];
  const clock = [points[0].moving];
  const metersPerDegree = (EARTH_M * Math.PI) / 180;
  let last = points[0];
  for (const point of points.slice(1)) {
    const d = haversineM(last, point);
    if (d < 0.5) {
      if (raw.at(-1) == null) raw[raw.length - 1] = point.ele;
      continue;
    }
    dist.push(dist.at(-1) + d);
    raw.push(point.ele);
    clock.push(point.moving);
    // Proyección local: vale para dibujar la planta. El resto evita el salto en ±180°.
    const dLon = ((point.lon - last.lon + 540) % 360) - 180;
    plan.push([
      plan.at(-1)[0] + dLon * metersPerDegree * Math.cos((points[0].lat * Math.PI) / 180),
      (point.lat - points[0].lat) * metersPerDegree,
    ]);
    last = point;
  }
  const total = dist.at(-1);
  if (total < 100) return fail("El recorrido es demasiado corto.");
  if (total > MAX_KM * 1000) return fail(`El recorrido pasa de ${MAX_KM} km.`);
  const known = raw.flatMap((e, i) => (e == null ? [] : [{ d: dist[i], e }]));
  if (known.length === 0) return fail("El GPX no trae altitud.");

  const count = Math.max(2, Math.round(total / STEP_M));
  const stepM = total / count;
  const ele = [];
  const xy = [];
  const time = [];
  let k = 0;
  let p = 0;
  for (let i = 0; i <= count; i++) {
    const d = i * stepM;
    while (k < known.length - 2 && known[k + 1].d < d) k++;
    const a = known[k];
    const b = known[Math.min(k + 1, known.length - 1)];
    const t = b.d > a.d ? Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d))) : 0;
    ele.push(a.e + (b.e - a.e) * t);
    while (p < dist.length - 2 && dist[p + 1] < d) p++;
    const u = Math.min(1, (d - dist[p]) / (dist[p + 1] - dist[p]));
    xy.push([0, 1].map((axis) => Math.round(plan[p][axis] + (plan[p + 1][axis] - plan[p][axis]) * u)));
    time.push(clock[p] + (clock[p + 1] - clock[p]) * u);
  }
  const profile = smooth(smooth(ele)).map((e) => Math.round(e * 100) / 100);
  if (profile.some((e) => e < -500 || e > 9000)) return fail("El GPX tiene altitudes imposibles.");
  const route = routeFromProfile(name, stepM, profile, xy);
  if (clock[0] != null) route.time = time.map((t) => Math.round(t * 100) / 100);
  return route;
}

/**
 * Puertos: subidas de al menos 80 m de desnivel y un 3 % de media.
 *
 * Se trabaja sobre `altitud − 2 % · distancia`, que crece solo cuando la
 * pendiente pasa del 2 %. Un puerto va de un mínimo al máximo siguiente y
 * se cierra cuando esa curva cae 25 m (por ejemplo 1,2 km de llano), así un
 * descanso corto no lo parte en dos.
 */
export function findClimbs(route) {
  const { ele, stepM } = route;
  const tilted = ele.map((e, i) => e - 0.02 * i * stepM);
  const climbs = [];
  let low = 0;
  let top = 0;
  const close = () => {
    const lengthM = (top - low) * stepM;
    const gainM = ele[top] - ele[low];
    const grade = lengthM > 0 ? (gainM / lengthM) * 100 : 0;
    if (gainM >= 80 && grade >= 3) climbs.push({ start: low, end: top, lengthM, gainM, grade });
  };
  for (let i = 1; i < ele.length; i++) {
    if (tilted[i] > tilted[top]) top = i;
    else if (top > low && tilted[top] - tilted[i] > 25) {
      close();
      low = top = i;
    } else if (tilted[i] <= tilted[low]) low = top = i;
  }
  close();
  return climbs;
}

/**
 * Recorre la ruta a potencia constante, teniendo en cuenta la inercia:
 *
 *   m · dv/dt = P_rueda / v − (F_rodadura + F_gravedad + F_aire)
 *
 * El término P/v se toma al final del paso (Euler semiimplícito), lo que da
 * una ecuación de segundo grado con una única raíz positiva: es estable
 * también al arrancar parado. En las bajadas, al llegar a maxKmh se frena.
 */
export function simulateRoute(route, rider) {
  const { powerW } = rider;
  if (!Number.isFinite(powerW) || powerW < 30 || powerW > MAX_POWER_W) {
    return fail("La potencia tiene que estar entre 30 y 2000 W.");
  }
  const run = advance(route, rider, DT);
  if (!run.ok) return run;
  const { time, speed, brakingS } = run;
  const t = time.at(-1);

  const climbs = findClimbs(route).map((climb) => {
    const timeSeconds = time[climb.end] - time[climb.start];
    return {
      ...climb,
      timeSeconds,
      vKmh: (climb.lengthM / timeSeconds) * 3.6,
      vam: climb.gainM / (timeSeconds / 3600),
    };
  });
  return {
    ok: true,
    timeSeconds: t,
    vKmh: (route.distanceM / t) * 3.6,
    wkg: powerW / rider.riderMassKg,
    brakingS,
    time,
    speed,
    climbs,
  };
}

/** El bucle de simulateRoute: tiempo y velocidad en cada punto del perfil. */
function advance(route, rider, dt) {
  const { powerW, maxKmh } = rider;
  if (!Number.isFinite(maxKmh) || maxKmh < 20 || maxKmh > 120) {
    return fail("La velocidad máxima tiene que estar entre 20 y 120 km/h.");
  }
  const { ele, stepM } = route;
  const mass = rider.riderMassKg + rider.bikeMassKg;
  const wheelW = powerW * (1 - rider.etaPercent / 100);
  const vMax = maxKmh / 3.6;
  const time = [0];
  const speed = [0];
  let v = 0;
  let t = 0;
  let x = 0;
  let brakingS = 0;

  for (let i = 0; i < ele.length - 1; i++) {
    const slope = ((ele[i + 1] - ele[i]) / stepM) * 100;
    const gradePercent = Math.max(-MAX_GRADE, Math.min(MAX_GRADE, slope));
    const rho = standardAtmosphere((ele[i] + ele[i + 1]) / 2).rho;
    const end = (i + 1) * stepM;
    while (x < end) {
      const forces = powerFromSpeed({
        ...rider, gradePercent, rho, windHeadKmh: 0, vKmh: Math.max(v, 0.01) * 3.6,
      });
      if (!forces.ok) return forces;
      const b = v - (dt * (forces.Froll + forces.Fgrav + forces.Faero)) / mass;
      let next = (b + Math.sqrt(b * b + (4 * dt * wheelW) / mass)) / 2;
      const braking = next > vMax;
      if (braking) next = vMax;
      const moved = ((v + next) / 2) * dt;
      // El último paso del tramo se recorta para acabar justo en su límite.
      const part = Math.min(1, (end - x) / moved);
      x = part < 1 ? end : x + moved;
      t += dt * part;
      if (braking) brakingS += dt * part;
      v += (next - v) * part;
      if (part === 1 && end - x < 1e-6) x = end;
    }
    time.push(t);
    speed.push(v * 3.6);
  }
  return { ok: true, time, speed, brakingS };
}

/* Entrenamientos */
const STOP_MS = 0.7; // por debajo de 2,5 km/h se considera parado
const STOP_WINDOW_S = 10;
const BLOCK_M = 60;
const MAX_RIDE_MS = 33; // 119 km/h: lo que pase de ahí es un salto del GPS
const SPEED_HALF = 1; // velocidad medida sobre ±20 m

/**
 * Como buildRoute, pero con `time[i]`: segundos en movimiento al pasar por el
 * punto i. Las paradas se quitan, tanto si el ciclocomputador hizo pausa (un
 * salto en la hora) como si siguió grabando quieto (el GPS baila en el sitio).
 */
export function buildRide({ name, points }) {
  const timed = [];
  for (const point of points) {
    if (point.time != null && !(point.time <= timed.at(-1)?.time)) timed.push(point);
  }
  if (timed.length < 2 || timed.length < points.length / 2) {
    return fail("Este GPX es una ruta, no un entrenamiento: no trae la hora de cada punto.");
  }
  const still = timed.map((point, i) => {
    let far = 0;
    let span = 0;
    for (const dir of [-1, 1]) {
      for (let j = i + dir; timed[j] && Math.abs(timed[j].time - point.time) <= STOP_WINDOW_S; j += dir) {
        far = Math.max(far, haversineM(point, timed[j]));
        span = Math.max(span, Math.abs(timed[j].time - point.time));
      }
    }
    return span > 0 && far / span < STOP_MS;
  });
  const kept = [{ ...timed[0], moving: 0 }];
  let moving = 0;
  let powerS = 0;
  let joules = 0;
  for (let i = 1; i < timed.length; i++) {
    const dt = timed[i].time - timed[i - 1].time;
    const paused = dt >= STOP_WINDOW_S && haversineM(timed[i - 1], timed[i]) / dt < STOP_MS;
    if (still[i] && still[i - 1]) continue;
    if (!paused) {
      moving += dt;
      if (timed[i].power != null) {
        powerS += dt;
        joules += timed[i].power * dt;
      }
    }
    kept.push({ ...timed[i], moving });
  }
  const ride = buildRoute({ name, points: kept });
  if (!ride.ok) return ride;
  if (!(ride.time.at(-1) > 0)) return fail("El entrenamiento no tiene tiempo en movimiento.");
  // Vatios del potenciómetro, si cubren casi todo el entrenamiento.
  ride.measuredW = powerS > moving * 0.9 && joules > 0 ? Math.round(joules / powerS) : null;
  return ride;
}

/** Potencia constante que recorre la ruta en `seconds` (secante acotada), o null si no hay ninguna. */
function powerForTime(route, rider, seconds, guess) {
  // Con pasos de 1 s el tiempo cambia menos de 1 s en 8 horas, y cuesta la mitad.
  const excess = (powerW) => advance(route, { ...rider, powerW }, 1).time.at(-1) / seconds - 1;
  let [low, high] = [1, MAX_POWER_W];
  let a = Math.min(1000, Math.max(20, guess));
  let fa = excess(a);
  let b = a * 1.1;
  for (let i = 0; i < 30; i++) {
    const fb = excess(b);
    if (Math.abs(fb) < 1e-5) return b;
    if (fb > 0) low = Math.max(low, b);
    else high = Math.min(high, b);
    if (high - low < 0.01) break;
    let next = b - (fb * (b - a)) / (fb - fa);
    if (!(next > low && next < high)) next = Math.sqrt(low * high);
    [a, fa, b] = [b, fb, next];
  }
  return high === MAX_POWER_W ? null : (low + high) / 2;
}

/**
 * La simulación al revés: de la velocidad real salen los vatios. En cada
 * bloque de unos 60 m se suma la energía gastada en rodadura, subida, aire y
 * cambio de velocidad. Si sale negativa es que se frenó o se dejó caer la
 * bici: esos bloques cuentan como 0 W, pero su tiempo entra en la media.
 *
 * Los bloques son cortos a propósito: con 200 m, un frenazo y su relanzamiento
 * caían en el mismo bloque, se anulaban y faltaban vatios.
 *
 * `constantW` es la potencia constante que da ese mismo tiempo en
 * simulateRoute. No es la media: en montaña sale más alta, porque supone
 * pedalear también en las bajadas.
 */
export function estimatePower(ride, rider) {
  const check = simulateRoute({ ele: [0, 0], stepM: 1, distanceM: 1 }, { ...rider, powerW: 100 });
  if (!check.ok) return check; // datos fuera de rango: el mismo aviso que al planear
  const { ele, stepM, time } = ride;
  const last = ele.length - 1;
  const mass = rider.riderMassKg + rider.bikeMassKg;
  const v = ele.map((_, i) => {
    const a = Math.max(0, i - SPEED_HALF);
    const b = Math.min(last, i + SPEED_HALF);
    return Math.min(MAX_RIDE_MS, ((b - a) * stepM) / Math.max(0.01, time[b] - time[a]));
  });
  const work = [];
  for (let i = 0; i < last; i++) {
    const slope = ((ele[i + 1] - ele[i]) / stepM) * 100;
    const forces = powerFromSpeed({
      ...rider,
      gradePercent: Math.max(-MAX_GRADE, Math.min(MAX_GRADE, slope)),
      rho: standardAtmosphere((ele[i] + ele[i + 1]) / 2).rho,
      windHeadKmh: 0,
      vKmh: ((v[i] + v[i + 1]) / 2) * 3.6,
    });
    if (!forces.ok) return forces;
    work.push((forces.Froll + forces.Fgrav + forces.Faero) * stepM + (mass * (v[i + 1] ** 2 - v[i] ** 2)) / 2);
  }
  const block = Math.max(1, Math.round(BLOCK_M / stepM));
  const mean = (from, to) => {
    let joules = 0;
    for (let i = from; i < to; i += block) {
      let sum = 0;
      for (let j = i; j < Math.min(to, i + block); j++) sum += work[j];
      joules += Math.max(0, sum);
    }
    return joules / (1 - rider.etaPercent / 100) / (time[to] - time[from]);
  };
  const climbs = findClimbs(ride).map((climb) => {
    const timeSeconds = time[climb.end] - time[climb.start];
    const powerW = mean(climb.start, climb.end);
    return {
      ...climb,
      timeSeconds,
      powerW,
      wkg: powerW / rider.riderMassKg,
      vKmh: (climb.lengthM / timeSeconds) * 3.6,
      vam: climb.gainM / (timeSeconds / 3600),
    };
  });
  const powerW = mean(0, last);
  return {
    ok: true,
    powerW,
    constantW: powerForTime(ride, rider, time[last], powerW),
    wkg: powerW / rider.riderMassKg,
    timeSeconds: time[last],
    vKmh: (ride.distanceM / time[last]) * 3.6,
    time,
    speed: v.map((x) => x * 3.6),
    climbs,
  };
}
