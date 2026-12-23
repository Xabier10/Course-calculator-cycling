/**
 * Dibuja la ruta en relieve: una cortina que sube desde el suelo hasta la
 * altitud de cada punto, vista en perspectiva paralela.
 *
 * camera.turn  giro en radianes (0 = norte arriba)
 * camera.top   0 = en relieve, 1 = desde arriba
 *
 * Devuelve dónde queda en pantalla la cima de cada puerto.
 */
const MAX_WALLS = 500;
const MAX_HEIGHT = 130;
const TAG_ROOM = 62;
const SQUASH = 0.48;
const LIGHT = { steep: [226, 61, 46], climb: [255, 132, 92], flat: [70, 140, 214], down: [150, 196, 238] };
const DARK = { steep: [244, 84, 68], climb: [255, 150, 112], flat: [104, 172, 240], down: [150, 180, 214] };

const tone = (tones, grade) =>
  grade > 6 ? tones.steep : grade > 3 ? tones.climb : grade > -1.5 ? tones.flat : tones.down;

export function drawRelief(canvas, route, climbs, { turn, top, position, head }) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return [];
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const { xy, ele, stepM } = route;
  const last = ele.length - 1;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const tones = dark ? DARK : LIGHT;

  // Encuadre: un círculo que contiene la ruta, para que al girar no cambie de tamaño.
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  let [low, high] = [Infinity, -Infinity];
  for (let i = 0; i <= last; i++) {
    minX = Math.min(minX, xy[i][0]);
    maxX = Math.max(maxX, xy[i][0]);
    minY = Math.min(minY, xy[i][1]);
    maxY = Math.max(maxY, xy[i][1]);
    low = Math.min(low, ele[i]);
    high = Math.max(high, ele[i]);
  }
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  let radius = 1;
  for (const [x, y] of xy) radius = Math.max(radius, Math.hypot(x - midX, y - midY));

  const free = height - head - 40; // 40: lo que tapa la hoja de abajo
  const side = width / 2 - 26;
  // Exageración vertical: hasta 30 veces, para que un puerto se note sin inventar montañas en llano.
  const lift = Math.min(MAX_HEIGHT, free * 0.3, ((high - low) * 30 * side) / radius);
  // En relieve se reserva arriba el sitio de las cimas y sus etiquetas, sea cual sea el giro.
  const flatRadius = Math.min(side, (free - TAG_ROOM - lift) / (2 * SQUASH));
  const topRadius = Math.min(side, free / 2 - 12);
  const mix = (a, b) => a + (b - a) * top;
  const scale = mix(flatRadius, topRadius) / radius;
  const squash = mix(SQUASH, 1);
  const rise = (lift / Math.max(1, high - low)) * Math.sqrt(Math.max(0, 1 - top * top));
  const centreX = width / 2;
  const centreY = head + mix(TAG_ROOM + lift + flatRadius * SQUASH, free / 2);
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const project = (i) => {
    const x = (xy[i][0] - midX) * scale;
    const y = -(xy[i][1] - midY) * scale;
    const depth = x * sin + y * cos;
    const ground = centreY + depth * squash;
    return { x: centreX + x * cos - y * sin, ground, y: ground - (ele[i] - low) * rise - 6 * (1 - top), depth };
  };

  const every = Math.max(1, Math.ceil(last / MAX_WALLS));
  const index = [];
  for (let i = 0; i < last; i += every) index.push(i);
  index.push(last);
  const points = index.map(project);

  // Sombra en el suelo
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.beginPath();
  for (const p of points) ctx.lineTo(p.x + 5, p.ground + 8);
  ctx.strokeStyle = dark ? "rgb(3 14 32 / 0.45)" : "rgb(10 44 82 / 0.2)";
  ctx.lineWidth = 10;
  ctx.stroke();

  // El color sale de la pendiente media de unos 500 m: con la de cada pared saldría a rayas.
  const reach = Math.round(250 / stepM);
  const walls = [];
  for (let k = 0; k < points.length - 1; k++) {
    const a = points[k];
    const b = points[k + 1];
    const from = Math.max(0, index[k] - reach);
    const to = Math.min(last, index[k + 1] + reach);
    const grade = ((ele[to] - ele[from]) / ((to - from) * stepM)) * 100;
    const dx = Math.abs(b.x - a.x);
    const light = 0.78 + 0.22 * (dx / (Math.hypot(dx, b.depth - a.depth) || 1));
    // Si se vuelve por la misma carretera, la ida queda delante; sin esto se mezclarían a rayas.
    walls.push({ a, b, depth: a.depth + b.depth - (16 * k) / points.length, rgb: tone(tones, grade), light });
  }
  walls.sort((p, q) => p.depth - q.depth);
  for (const { a, b, rgb, light } of walls) {
    const side = `rgb(${rgb.map((c) => Math.round(c * light)).join(" ")})`;
    ctx.beginPath();
    ctx.moveTo(a.x, a.ground);
    ctx.lineTo(b.x, b.ground);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(a.x, a.y);
    ctx.closePath();
    ctx.fillStyle = ctx.strokeStyle = side;
    ctx.lineWidth = 0.7;
    ctx.fill();
    ctx.stroke();
    // Borde superior: en claro en relieve y, desde arriba, el trazo de la ruta.
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    const climbing = rgb === tones.steep || rgb === tones.climb;
    ctx.strokeStyle = top > 0.5 ? (climbing ? `rgb(${rgb.join(" ")})` : "#ffffff") : `rgb(${rgb.map((c) => Math.round(c + (255 - c) * 0.45)).join(" ")})`;
    ctx.lineWidth = 1.8 + 3.2 * top;
    ctx.stroke();
  }

  const peaks = climbs.map((c) => project(c.end));
  if (climbs.length <= 3 && top <= 0.5) {
    ctx.strokeStyle = dark ? "#eaf3fc" : "#0a2c52";
    ctx.lineWidth = 1.5;
    for (const p of peaks) {
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x, p.y - 16);
      ctx.stroke();
    }
  }

  const me = project(position);
  ctx.beginPath();
  ctx.arc(me.x, me.y, 8, 0, 2 * Math.PI);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#0a2c52";
  ctx.lineWidth = 4;
  ctx.fill();
  ctx.stroke();
  return peaks;
}
