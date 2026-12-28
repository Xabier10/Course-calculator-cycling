import { CRR_PRESETS, formatDuration, parseDecimal } from "./physics.js";
import { buildRide, buildRoute, estimatePower, parseGpx, routeFromProfile, simulateRoute } from "./route.js";
import { drawRelief } from "./relief.js";

const STORAGE_KEY = "calculadora-rutas";
const MAX_FILE_BYTES = 60e6;
const $ = (id) => document.getElementById(id);
const num = (value, digits = 0) =>
  value.toLocaleString("es-ES", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const comma = (value) => String(value).replace(".", ",");
/** Tiempo de un puerto: «37:58», o «1:02:10» si pasa de la hora. */
const climbTime = (seconds) => formatDuration(seconds).replace(/^0:0?/, "");
const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** `tab`: parámetro principal. `better`: la mejora de la que se dice cuánto ahorra. */
const FIELDS = [
  { id: "powerW", tab: "Potencia", label: "Potencia media", unit: "W", value: "200", range: [80, 450, 1], better: 10, tip: "10 W más" },
  { id: "riderMassKg", tab: "Tu peso", label: "Tu peso", unit: "kg", value: "75", range: [40, 120, 0.5], better: -1, tip: "1 kg menos" },
  { id: "cda", tab: "CdA", label: "Aerodinámica (CdA)", unit: "m²", value: "0,32", range: [0.18, 0.6, 0.005], better: -0.01, tip: "0,01 m² menos" },
  { id: "crr", tab: "Crr", label: "Rodadura (Crr)", unit: "", value: "0,00363", range: [0.002, 0.012, 0.0001], better: -0.0005, tip: "0,0005 menos" },
  { id: "tyre", label: "Cubierta", value: "gp5000" },
  { id: "bikeMassKg", label: "Bici, ropa y bidones", unit: "kg", value: "9", range: [5, 25, 0.1] },
  { id: "maxKmh", label: "Máxima bajando", unit: "km/h", value: "60", range: [30, 100, 1] },
  { id: "etaPercent", label: "Pérdida de transmisión", unit: "%", value: "3", range: [0, 8, 0.5] },
];
const TABS = FIELDS.filter((field) => field.tab);
const values = Object.fromEntries(FIELDS.map((field) => [field.id, field.value]));
/** Dos modos con la misma pantalla: «plan» da el tiempo de una ruta; «ride», los vatios de un entrenamiento. */
const MODES = {
  plan: {
    title: "Calculadora de rutas",
    intro: "Cuánto tardarías en completar una ruta en bici.",
    open: "Abrir archivo GPX",
    other: "Abrir otra ruta",
    foot: "Potencia constante, sin viento, sin paradas y sin ir a rueda. La ruta y tus datos no salen de este dispositivo.",
  },
  ride: {
    title: "Potencia de un entreno",
    intro: "Los vatios que moviste, según tu peso y tu velocidad.",
    open: "Abrir entrenamiento GPX",
    other: "Abrir otro entrenamiento",
    foot: "Estimación sin viento ni ir a rueda: es más fiable en los puertos que en llano, donde manda el CdA. Suma lo que pesan la ropa y los bidones en «Más ajustes». Las paradas no cuentan; los ratos sin pedalear, sí, como 0 W. El entrenamiento y tus datos no salen de este dispositivo.",
  },
};
const PLAN_ONLY = ["powerW"];
const routes = { plan: null, ride: null };
let mode = "plan";
const camera = { turn: 0, top: 0 };
let selected = "powerW";
let route = null;
let result = null;
let rider = null;
let position = 0;
let openClimb = 0;
let pending = 0;
let painting = 0;
let saving = 0;
let comparing = 0;

/* Datos guardados */
function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    for (const { id } of FIELDS) {
      if (typeof saved?.values?.[id] === "string") values[id] = saved.values[id].slice(0, 20);
    }
    // Quien tenía una de las cubiertas retiradas pasa a la de entrenar, que las sustituye.
    if (values.tyre.startsWith("ordu-")) values.crr = comma(CRR_PRESETS[0].crr);
    if (saved?.mode === "ride") mode = "ride";
    routes.plan = restore(saved?.route);
    const ride = restore(saved?.ride);
    const { time, measuredW } = saved?.ride ?? {};
    if (ride && Array.isArray(time) && time.length === ride.ele.length && time.every(Number.isFinite)) {
      routes.ride = { ...ride, time, measuredW: Number.isFinite(measuredW) ? measuredW : null };
    }
  } catch {
    // Datos ilegibles o almacenamiento bloqueado: se empieza de cero.
  }
  route = routes[mode];
}

function restore(r) {
  if (r && r.stepM > 0 && Array.isArray(r.ele) && r.ele.length > 1 && r.ele.every(Number.isFinite)) {
    const xy =
      Array.isArray(r.xy) && r.xy.length === r.ele.length && r.xy.every((p) => p?.length === 2 && p.every(Number.isFinite))
        ? r.xy
        : r.ele.map((_, i) => [i * r.stepM, 0]);
    return routeFromProfile(String(r.name), r.stepM, r.ele, xy);
  }
  return null;
}

function save() {
  // La planta va en metros desde la salida: las coordenadas del GPX no se guardan.
  // Del entrenamiento quedan los segundos desde la salida, no la fecha ni la hora.
  const keep = (r) =>
    r && { name: r.name, stepM: r.stepM, ele: r.ele, xy: r.xy, time: r.time, measuredW: r.measuredW };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode, values, route: keep(routes.plan), ride: keep(routes.ride) }));
  } catch {
    // Sin espacio o en modo privado: la app funciona igual, pero no recuerda.
  }
}

/* Parámetros */
function buildFields() {
  $("tabs").innerHTML = TABS.map(
    (f) => `<button type="button" data-tab="${f.id}">${f.tab}<strong></strong></button>`,
  ).join("");
  for (const button of $("tabs").children) button.addEventListener("click", () => selectTab(button.dataset.tab));

  for (const field of FIELDS) {
    const box = document.createElement("div");
    box.className = "field";
    box.dataset.for = field.id;
    const control =
      field.id === "tyre"
        ? `<select id="tyre">${CRR_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}</select>`
        : `<input id="${field.id}" inputmode="decimal" enterkeyhint="done" autocomplete="off" />${field.unit ? `<span class="unit">${field.unit}</span>` : ""}`;
    const [min, max, step] = field.range ?? [];
    const slider = field.range
      ? `<input type="range" id="${field.id}-range" min="${min}" max="${max}" step="${step}" aria-label="${field.label}" />`
      : "";
    box.innerHTML = `<label for="${field.id}">${field.label}</label><div class="control">${control}</div>${slider}`;
    $(field.tab || field.id === "tyre" ? "panels" : "more").append(box);
    const input = $(field.id);
    input.value = values[field.id];
    input.addEventListener("input", () => onInput(field.id, input.value));
    const range = $(`${field.id}-range`);
    if (!range) continue;
    syncRange(field.id);
    range.addEventListener("input", () => {
      input.value = comma(range.valueAsNumber);
      onInput(field.id, input.value);
      fill(range);
    });
  }
  showTyre();
  selectTab(selected);
}

function selectTab(id) {
  selected = id;
  for (const button of $("tabs").children) button.setAttribute("aria-pressed", button.dataset.tab === id);
  for (const box of $("panels").children) box.hidden = box.dataset.for !== id && !(id === "crr" && box.dataset.for === "tyre");
  compare();
}

function fill(range) {
  range.style.setProperty("--fill", `${((range.value - range.min) / (range.max - range.min)) * 100}%`);
}

function syncRange(id) {
  const range = $(`${id}-range`);
  const value = parseDecimal(values[id]);
  if (!range || value == null) return;
  if (document.activeElement !== range) range.value = value;
  fill(range);
}

/** La cubierta sale del Crr. «A mano» solo está en la lista mientras el Crr no es el de ninguna. */
function showTyre() {
  const preset = CRR_PRESETS.find((p) => p.crr === parseDecimal(values.crr));
  $("tyre").querySelector('[value="manual"]')?.remove();
  if (!preset) $("tyre").add(new Option("A mano", "manual"));
  $("tyre").value = values.tyre = preset?.id ?? "manual";
}

function onInput(id, value) {
  values[id] = value;
  if (id === "tyre") {
    const preset = CRR_PRESETS.find((p) => p.id === value);
    if (preset) $("crr").value = values.crr = comma(preset.crr);
  }
  if (id === "tyre" || id === "crr") showTyre();
  syncRange(id);
  syncRange("crr");
  // Al arrastrar llegan muchos cambios seguidos: se calcula una vez por fotograma.
  pending ||= requestAnimationFrame(() => {
    pending = 0;
    calculate();
  });
  clearTimeout(saving);
  saving = setTimeout(save, 200);
}

/* Cálculo */
const watts = (value) => `${num(value)} W`;
/** Lo que se destaca de cada puerto: el tiempo al planear, los vatios al analizar. */
const climbFigure = (c) => (mode === "ride" ? watts(c.powerW) : climbTime(c.timeSeconds));

function calculate() {
  rider = {};
  let error = null;
  for (const { id, label } of FIELDS) {
    if (id === "tyre" || (mode === "ride" && PLAN_ONLY.includes(id))) continue;
    rider[id] = parseDecimal(values[id]);
    const bad = rider[id] == null;
    $(id).closest(".control").classList.toggle("is-invalid", bad);
    const tab = document.querySelector(`[data-tab="${id}"]`);
    if (tab) {
      tab.classList.toggle("bad", bad);
      tab.lastElementChild.textContent = bad ? "—" : values[id].trim().replace(".", ",");
    }
    if (bad) error ??= `Falta un número válido en «${label}».`;
  }
  result = null;
  if (route && !error) {
    const r = mode === "ride" ? estimatePower(route, rider) : simulateRoute(route, rider);
    if (r.ok) result = r;
    else error = r.error;
  }
  $("error").hidden = !error;
  $("error").textContent = error ?? "";
  $("time").hidden = !result;
  for (const id of ["ride-line", "measured", "constant"]) $(id).hidden = !result || mode !== "ride";
  $("climbs").hidden = !result?.climbs.length;
  if (result) {
    const ride = mode === "ride";
    const time = formatDuration(result.timeSeconds);
    const kmh = `${num(result.vKmh, 1)} km/h`;
    $("time").textContent = $("mini-time").textContent = ride ? watts(result.powerW) : time;
    $("mini-avg").textContent = ride ? `${num(result.wkg, 2)} W/kg` : kmh;
    $("route-line").textContent = `${num(route.distanceM / 1000, 1)} km, ${num(route.gain)} m de subida, ${ride ? time : kmh}`;
    $("ride-line").textContent = ride ? `${num(result.wkg, 2)} W/kg de media, a ${kmh}` : "";
    $("measured").textContent = ride && route.measuredW ? `Tu potenciómetro marcó ${watts(route.measuredW)} de media.` : "";
    $("constant").textContent =
      ride && result.constantW ? `En «Planear ruta», este tiempo sale con ${watts(result.constantW)} constantes.` : "";
    drawClimbList();
  }
  showPosition();
  paint();
  compare();
}

/** Cuánto ahorra una pequeña mejora. Es otra simulación, así que espera a que pares de mover. */
function compare() {
  clearTimeout(comparing);
  $("saves").textContent = "";
  if (!result || mode === "ride") return;
  comparing = setTimeout(() => {
    const field = FIELDS.find((f) => f.id === selected);
    const other = simulateRoute(route, { ...rider, [selected]: rider[selected] + field.better });
    if (!result || !other.ok) return;
    const saved = result.timeSeconds - other.timeSeconds;
    if (saved >= 0.5) $("saves").textContent = `Con ${field.tip} ahorras ${formatDuration(saved).replace(/^0:0?/, "")}`;
  }, 150);
}

/* Relieve */
function paint() {
  painting ||= requestAnimationFrame(() => {
    painting = 0;
    if (!route) return;
    const canvas = $("relief");
    const header = document.querySelector(".stage header");
    const peaks = drawRelief(canvas, route, result?.climbs ?? [], {
      ...camera,
      position,
      head: header.offsetTop + header.offsetHeight,
    });
    placeTags(peaks, canvas.clientWidth, header.offsetTop + header.offsetHeight + 6);
  });
}

function placeTags(peaks, width, minTop) {
  const tags = $("tags");
  const small = peaks.length > 3 || camera.top > 0.5;
  // Se reutilizan los botones para no perder un toque ni el foco al redibujar.
  while (tags.children.length > peaks.length) tags.lastChild.remove();
  while (tags.children.length < peaks.length) {
    const button = document.createElement("button");
    const index = tags.children.length;
    button.type = "button";
    button.addEventListener("click", () => showSign(index));
    tags.append(button);
  }
  const placed = [];
  for (const [i, peak] of peaks.entries()) {
    const c = result.climbs[i];
    const button = tags.children[i];
    button.className = small ? "dot" : "";
    button.setAttribute("aria-label", `Puerto ${i + 1}: ${climbFigure(c)}, ver cartel`);
    button.innerHTML = small
      ? `<strong>${i + 1}</strong>`
      : `<strong>${climbFigure(c)}</strong>${num(c.lengthM / 1000, 1)} km al ${num(c.grade, 1)} %`;
    const w = button.offsetWidth;
    const h = button.offsetHeight;
    const x = Math.max(8, Math.min(width - w - 8, peak.x - w / 2));
    let y = Math.max(minTop, peak.y - h - 14);
    // Si pisa otra etiqueta, baja hasta encontrar hueco.
    for (let tries = 0; tries < 12; tries++) {
      const hit = placed.find((p) => x < p.x + p.w + 4 && p.x < x + w + 4 && y < p.y + p.h + 4 && p.y < y + h + 4);
      if (!hit) break;
      y = hit.y + hit.h + 5;
    }
    placed.push({ x, y, w, h });
    button.style.transform = `translate(${x}px, ${y}px)`;
  }
}

function setTop(on) {
  $("view").textContent = on ? "3D" : "2D";
  $("view").setAttribute("aria-label", on ? "Ver en relieve" : "Ver desde arriba");
  const from = { ...camera };
  // Desde arriba, el norte queda arriba; en relieve se vuelve al giro que había.
  const turn = on ? 0 : (setTop.turn ?? DEFAULT_TURN);
  if (on) setTop.turn = camera.turn;
  const start = performance.now();
  const frame = (now) => {
    const t = calm.matches ? 1 : Math.min(1, Math.max(0, (now - start) / 450));
    const k = t * t * (3 - 2 * t);
    camera.top = from.top + ((on ? 1 : 0) - from.top) * k;
    camera.turn = from.turn + (turn - from.turn) * k;
    paint();
    if (t < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
const DEFAULT_TURN = 0.4;
camera.turn = DEFAULT_TURN;

/* Recorrido */
const THUMB = 14;
function drawProfile() {
  const svg = $("profile");
  const width = svg.clientWidth;
  if (!route || !width) return;
  const { ele } = route;
  const low = ele.reduce((a, b) => Math.min(a, b));
  const span = Math.max(50, ele.reduce((a, b) => Math.max(a, b)) - low);
  const x = (i) => THUMB + (i / (ele.length - 1)) * (width - 2 * THUMB);
  const y = (e) => 42 - ((e - low) / span) * 40;
  const every = Math.max(1, Math.floor(ele.length / width));
  const area = (from, to, cls) => {
    let d = `M${x(from).toFixed(1)},48`;
    for (let i = from; i < to; i += every) d += `L${x(i).toFixed(1)},${y(ele[i]).toFixed(1)}`;
    return `<path class="${cls}" d="${d}L${x(to).toFixed(1)},${y(ele[to]).toFixed(1)}V48Z"/>`;
  };
  svg.innerHTML = `${area(0, ele.length - 1, "area")}${(result?.climbs ?? []).map((c) => area(c.start, c.end, "climb")).join("")}<line y1="0" y2="48"/>`;
  showPosition();
}

function showPosition() {
  if (!route) return;
  const last = route.ele.length - 1;
  position = Math.min(position, last);
  const line = document.querySelector("#profile line");
  if (line) {
    const px = THUMB + (position / last) * ($("profile").clientWidth - 2 * THUMB);
    line.setAttribute("x1", px);
    line.setAttribute("x2", px);
  }
  fill($("pos"));
  const km = `km ${num((position * route.stepM) / 1000, 1)}`;
  $("here").textContent = result
    ? `${km}, ${num(result.speed[position])} km/h, ${formatDuration(result.time[position])}`
    : km;
  $("pos").setAttribute("aria-valuetext", $("here").textContent);
}

/* Puertos */
function drawClimbList() {
  const list = $("climb-list");
  const { climbs } = result;
  while (list.children.length > climbs.length) list.lastChild.remove();
  while (list.children.length < climbs.length) {
    const index = list.children.length;
    const li = document.createElement("li");
    li.innerHTML = `<button type="button"><i>${index + 1}</i><span></span><strong></strong></button>`;
    li.firstChild.addEventListener("click", () => showSign(index));
    list.append(li);
  }
  for (const [i, c] of climbs.entries()) {
    const [, text, time] = list.children[i].firstChild.children;
    text.innerHTML = `${num(c.lengthM / 1000, 1)} km al ${num(c.grade, 1)} %<small>Desde el km ${num((c.start * route.stepM) / 1000, 1)}, ${num(c.gainM)} m de subida</small>`;
    time.textContent = climbFigure(c);
  }
}

function showSign(index) {
  if (!result?.climbs[index]) return;
  openClimb = index;
  const c = result.climbs[index];
  $("sign-title").textContent = `Puerto ${index + 1}`;
  $("sign-line").textContent = `${num(c.lengthM / 1000, 1)} km al ${num(c.grade, 1)} %, desde el km ${num((c.start * route.stepM) / 1000, 1)}`;
  $("sign-time").textContent = climbFigure(c);
  $("sign-time").classList.toggle("long", mode === "ride" || c.timeSeconds >= 3600);
  $("sign-facts").innerHTML = [
    mode === "ride" ? ["Tiempo", climbTime(c.timeSeconds), ""] : ["Desnivel", num(c.gainM), "m"],
    ["Velocidad", num(c.vKmh, 1), "km/h"],
    ["VAM", num(c.vam), "m/h"],
    ["Potencia", num(c.wkg ?? result.wkg, 2), "W/kg"],
  ]
    .map(([name, value, unit]) => `<div><dt>${name}</dt><dd>${value} <small>${unit}</small></dd></div>`)
    .join("");
  $("sign-prev").disabled = index === 0;
  $("sign-next").disabled = index === result.climbs.length - 1;
  if (!$("sign").open) $("sign").showModal();
  drawSign();
}

/** Una columna por kilómetro (o medio, o dos, según lo largo que sea), con su pendiente. */
function drawSign() {
  const svg = $("sign-chart");
  const c = result?.climbs[openClimb];
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  if (!c || !width) return;
  const { ele, stepM } = route;
  const km = c.lengthM / 1000;
  const size = km < 4 ? 0.5 : km <= 14 ? 1 : Math.ceil(km / 14);
  const at = (metres) => {
    const x = Math.min(c.end, c.start + metres / stepM);
    const i = Math.min(c.end - 1, Math.floor(x));
    return ele[i] + (ele[i + 1] - ele[i]) * (x - i);
  };
  const low = ele[c.start];
  const high = ele.slice(c.start, c.end + 1).reduce((a, b) => Math.max(a, b));
  const base = height - 28;
  const x = (metres) => 20 + (metres / c.lengthM) * (width - 40);
  const y = (e) => base - 44 - (Math.max(0, e - low) / (high - low)) * (base - 60);
  const tone = (g) => (g < 0.5 ? "#6b7076" : g < 4 ? "#1f6fc0" : g < 7 ? "#d81e34" : "#000000");
  let out = "";
  let to = 0;
  for (let from = 0; to < c.lengthM; from = to) {
    to = from + size * 1000;
    // Un resto de menos de un cuarto de columna se suma a la última.
    if (c.lengthM - to < size * 250) to = c.lengthM;
    const g = ((at(to) - at(from)) / (to - from)) * 100;
    const [x0, x1] = [x(from), x(to) - (to < c.lengthM ? 2 : 0)];
    const mid = (x0 + x1) / 2;
    out += `<polygon points="${x0},${base} ${x0},${y(at(from))} ${x1},${y(at(to))} ${x1},${base}" fill="${tone(g)}"/>`;
    if (x1 - x0 < 20) continue;
    out += `<text x="${mid}" y="${base - 12}" text-anchor="middle" font-size="${x1 - x0 < 30 ? 16 : 21}" fill="#fff">${num(g, x1 - x0 < 24 ? 0 : 1)}</text>`;
    out += `<text x="${mid}" y="${base + 20}" text-anchor="middle" font-size="17">${num(to / 1000, Number.isInteger(size) && to < c.lengthM ? 0 : 1)}</text>`;
  }
  svg.setAttribute("aria-label", `Pendiente cada ${num(size, size < 1 ? 1 : 0)} km`);
  svg.innerHTML = out;
}

/* Ruta */
function showRoute() {
  const has = Boolean(route);
  const text = MODES[mode];
  document.body.classList.toggle("is-ride", mode === "ride");
  for (const button of $("modes").children) button.setAttribute("aria-pressed", button.dataset.mode === mode);
  for (const id of PLAN_ONLY) document.querySelector(`.field[data-for="${id}"]`).classList.toggle("off", mode === "ride");
  $("empty-plan").hidden = mode !== "plan";
  $("empty-ride").hidden = mode !== "ride";
  $("foot").textContent = text.foot;
  if (!has) {
    $("route-name").textContent = text.title;
    $("route-line").textContent = text.intro;
    $("tags").replaceChildren();
  }
  document.body.classList.toggle("has-route", has);
  // toggleAttribute y no .hidden, que en los SVG no hace nada.
  for (const id of ["relief", "ride", "form", "view"]) $(id).toggleAttribute("hidden", !has);
  for (const id of ["empty", "hills"]) $(id).toggleAttribute("hidden", has);
  $("open").textContent = has ? text.other : text.open;
  if (has) {
    $("route-name").textContent = route.name;
    $("route-line").textContent = `${num(route.distanceM / 1000, 1)} km, ${num(route.gain)} m de subida`;
    $("pos").max = route.ele.length - 1;
    $("pos").value = position = 0;
  }
  if (mode === "ride" && selected === "powerW") selectTab("riderMassKg");
  calculate();
  drawProfile();
}

function setMode(next) {
  mode = next;
  route = routes[mode];
  $("file-error").hidden = true;
  if (mode === "plan") selectTab("powerW");
  save();
  showRoute();
}

async function openFile(file) {
  if (!file) return;
  const target = mode;
  let next;
  try {
    if (file.size > MAX_FILE_BYTES) next = { ok: false, error: "El archivo es demasiado grande." };
    else {
      const parsed = parseGpx(await file.text());
      next = !parsed.ok ? parsed : target === "ride" ? buildRide(parsed) : buildRoute(parsed);
    }
  } catch {
    next = { ok: false, error: "No se pudo leer el archivo." };
  }
  if (target !== mode) return; // se cambió de modo mientras se leía
  $("file-error").hidden = next.ok;
  $("file-error").textContent = next.error ?? "";
  window.scrollTo({ top: 0 });
  if (!next.ok) return;
  route = routes[mode] = next;
  save();
  showRoute();
}

load();
buildFields();
showRoute();

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  document.activeElement?.blur();
});
for (const button of $("modes").children) button.addEventListener("click", () => setMode(button.dataset.mode));
$("open").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", (event) => {
  openFile(event.target.files[0]);
  event.target.value = "";
});
$("pos").addEventListener("input", () => {
  position = $("pos").valueAsNumber;
  showPosition();
  paint();
});
$("view").addEventListener("click", () => setTop($("view").textContent === "2D"));
$("sign-close").addEventListener("click", () => $("sign").close());
$("sign-prev").addEventListener("click", () => showSign(openClimb - 1));
$("sign-next").addEventListener("click", () => showSign(openClimb + 1));

const relief = $("relief");
let dragX = null;
relief.addEventListener("pointerdown", (event) => {
  dragX = event.clientX;
  relief.setPointerCapture(event.pointerId);
});
relief.addEventListener("pointermove", (event) => {
  if (dragX == null) return;
  camera.turn += (event.clientX - dragX) * 0.01;
  dragX = event.clientX;
  paint();
});
for (const type of ["pointerup", "pointercancel"]) relief.addEventListener(type, () => (dragX = null));
relief.addEventListener("keydown", (event) => {
  const step = { ArrowLeft: -0.15, ArrowRight: 0.15 }[event.key];
  if (!step) return;
  event.preventDefault();
  camera.turn += step;
  paint();
});

// El tamaño del lienzo solo cambia con el ancho o la orientación, no con la barra de Safari.
const sizes = new ResizeObserver(() => {
  drawProfile();
  paint();
  if ($("sign").open) drawSign();
});
sizes.observe($("stage"));
sizes.observe($("profile"));
sizes.observe($("sign-chart"));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);

// Al desplazar la página, el tiempo se queda arriba en una barra.
new IntersectionObserver((entries) => {
  // Con el móvil cargado pueden llegar varios avisos juntos: vale el último.
  $("mini").hidden = entries.at(-1).isIntersecting || !result;
}).observe($("time"));

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "update-available") $("update-banner").hidden = false;
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) navigator.serviceWorker.controller?.postMessage({ type: "check-update" });
  });
  $("update-reload").addEventListener("click", () => location.reload());
}
