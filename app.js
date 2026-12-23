import { CRR_PRESETS, formatDuration, parseDecimal } from "./physics.js";
import { buildRoute, findClimbs, parseGpx, routeFromProfile, simulateRoute } from "./route.js";

const STORAGE_KEY = "calculadora-rutas";
const MAX_FILE_BYTES = 60e6;
const $ = (id) => document.getElementById(id);
const num = (value, digits = 0) =>
  value.toLocaleString("es-ES", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Valores iniciales: los mismos que la calculadora de ciclismo. */
const FIELDS = [
  { id: "riderMassKg", label: "Tu peso", unit: "kg", value: "75", range: [40, 120, 0.5] },
  { id: "bikeMassKg", label: "Peso de la bici", unit: "kg", value: "9", range: [5, 25, 0.1] },
  { id: "powerW", label: "Potencia media", unit: "W", value: "200", range: [80, 450, 1] },
  { id: "cda", label: "Aerodinámica (CdA)", unit: "m²", value: "0,32", range: [0.18, 0.6, 0.005] },
  { id: "tyre", label: "Cubierta", value: "gp5000" },
  { id: "crr", label: "Rodadura (Crr)", unit: "", value: "0,00363", range: [0.002, 0.012, 0.0001] },
  { id: "maxKmh", label: "Máxima bajando", unit: "km/h", value: "60", range: [30, 100, 1], more: true },
  { id: "etaPercent", label: "Pérdida transmisión", unit: "%", value: "3", range: [0, 8, 0.5], more: true },
];
const values = Object.fromEntries(FIELDS.map((field) => [field.id, field.value]));
let route = null;
let result = null;
let pending = 0;
let saving = 0;

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    for (const { id } of FIELDS) {
      if (typeof saved?.values?.[id] === "string") values[id] = saved.values[id].slice(0, 20);
    }
    const r = saved?.route;
    if (r && r.stepM > 0 && Array.isArray(r.ele) && r.ele.length > 1 && r.ele.every(Number.isFinite)) {
      const xy =
        Array.isArray(r.xy) && r.xy.length === r.ele.length && r.xy.every((p) => p?.length === 2 && p.every(Number.isFinite))
          ? r.xy
          : null;
      route = routeFromProfile(String(r.name), r.stepM, r.ele, xy);
    }
  } catch {
    // Datos ilegibles o almacenamiento bloqueado: se empieza de cero.
  }
}

function save() {
  // La planta va en metros desde la salida: las coordenadas del GPX no se guardan.
  const kept = route && { name: route.name, stepM: route.stepM, ele: route.ele, xy: route.xy };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ values, route: kept }));
  } catch {
    // Sin espacio o en modo privado: la app funciona igual, pero no recuerda.
  }
}

function buildFields() {
  for (const field of FIELDS) {
    const box = document.createElement("div");
    box.className = field.id === "tyre" ? "field wide" : "field";
    const control =
      field.id === "tyre"
        ? `<select id="tyre">${CRR_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}<option value="manual">Otra</option></select>`
        : `<input id="${field.id}" inputmode="decimal" enterkeyhint="done" autocomplete="off" />${field.unit ? `<span class="unit">${field.unit}</span>` : ""}`;
    const [min, max, step] = field.range ?? [];
    const slider = field.range
      ? `<input type="range" id="${field.id}-range" min="${min}" max="${max}" step="${step}" aria-label="${field.label}" />`
      : "";
    box.innerHTML = `<label for="${field.id}">${field.label}</label><div class="control">${control}</div>${slider}`;
    $(field.more ? "more" : "fields").append(box);
    const input = $(field.id);
    input.value = values[field.id];
    input.addEventListener("input", () => onInput(field.id, input.value));
    const range = $(`${field.id}-range`);
    if (!range) continue;
    syncRange(field.id);
    range.addEventListener("input", () => {
      input.value = String(range.valueAsNumber).replace(".", ",");
      onInput(field.id, input.value);
    });
  }
  if (!$("tyre").value) $("tyre").value = values.tyre = "manual";
}

function syncRange(id) {
  const range = $(`${id}-range`);
  const value = parseDecimal(values[id]);
  if (range && value != null && document.activeElement !== range) range.value = value;
}

function onInput(id, value) {
  values[id] = value;
  if (id === "tyre") {
    const preset = CRR_PRESETS.find((p) => p.id === value);
    if (preset) $("crr").value = values.crr = String(preset.crr).replace(".", ",");
  }
  if (id === "crr") {
    const preset = CRR_PRESETS.find((p) => p.crr === parseDecimal(value));
    $("tyre").value = values.tyre = preset?.id ?? "manual";
  }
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

function calculate() {
  const rider = {};
  let missing = null;
  for (const { id, label } of FIELDS) {
    if (id === "tyre") continue;
    rider[id] = parseDecimal(values[id]);
    const bad = rider[id] == null;
    $(id).closest(".control").classList.toggle("is-invalid", bad);
    if (bad) missing ??= `Falta un número válido en «${label}».`;
  }
  result = null;
  let error = missing;
  if (route && !missing) {
    const r = simulateRoute(route, rider);
    if (r.ok) result = r;
    else error = r.error;
  }
  $("error").hidden = !error;
  $("error").textContent = error ?? "";
  $("result").hidden = !result;
  $("climbs").hidden = !result?.climbs.length;
  hideTip();
  if (!result) return;
  $("time").textContent = formatDuration(result.timeSeconds);
  $("avg").textContent = `${num(result.vKmh, 1)} km/h`;
  $("wkg").textContent = `${num(result.wkg, 2)} W/kg`;
  $("climb-list").innerHTML = result.climbs
    .map((c, i) => {
      const from = (c.start * route.stepM) / 1000;
      return `<li><span class="climb-n">${i + 1}</span>
        <span>${num(c.lengthM / 1000, 1)} km al ${num(c.grade, 1)} %</span>
        <span class="climb-time">${formatDuration(c.timeSeconds)}</span>
        <small>Empieza en el km ${num(from, 1)} · ${num(c.gainM)} m · ${num(c.vKmh, 1)} km/h · VAM ${num(c.vam)}</small></li>`;
    })
    .join("");
}

/* Perfil */
const H = 170;
const PAD = { left: 40, right: 6, top: 24, bottom: 20 };
let scale = null;
let planPoint = null;

function niceStep(span, count) {
  const rough = span / count;
  const base = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((m) => m * base).find((s) => s >= rough);
}

function drawProfile() {
  if (!route) return;
  const svg = $("profile");
  const width = svg.clientWidth;
  if (!width) return;
  const { ele, stepM } = route;
  const km = route.distanceM / 1000;
  const low = ele.reduce((a, b) => Math.min(a, b));
  const high = Math.max(ele.reduce((a, b) => Math.max(a, b)), low + 50);
  const yStep = niceStep(high - low, 3);
  const y0 = Math.floor(low / yStep) * yStep;
  const x = (i) => PAD.left + (i / (ele.length - 1)) * (width - PAD.left - PAD.right);
  const y = (e) => H - PAD.bottom - ((e - y0) / (high - y0)) * (H - PAD.top - PAD.bottom);
  scale = { x, width };
  const area = (from, to, cls) => {
    const every = Math.max(1, Math.floor(ele.length / width));
    let d = `M${x(from).toFixed(1)},${H - PAD.bottom}`;
    for (let i = from; i < to; i += every) d += `L${x(i).toFixed(1)},${y(ele[i]).toFixed(1)}`;
    return `<path class="${cls}" d="${d}L${x(to).toFixed(1)},${y(ele[to]).toFixed(1)}V${H - PAD.bottom}Z"/>`;
  };
  let grid = "";
  for (let e = y0; e <= high; e += yStep) {
    grid += `<line class="grid-line" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(e)}" y2="${y(e)}"/><text x="${PAD.left - 6}" y="${y(e) + 4}" text-anchor="end">${num(e)}</text>`;
  }
  const xStep = niceStep(km, 5);
  for (let k = 0; k <= km; k += xStep) {
    const px = x((k * 1000) / stepM);
    if (k > 0 && px > width - 22) break;
    grid += `<text x="${px}" y="${H - 4}" text-anchor="${k ? "middle" : "start"}">${num(k, xStep < 1 ? 1 : 0)}${k ? "" : " km"}</text>`;
  }
  let marks = "";
  let lastLabel = -Infinity;
  for (const [i, c] of findClimbs(route).entries()) {
    marks += area(c.start, c.end, "area-climb");
    const px = x(c.end);
    if (px - lastLabel < 16) continue;
    marks += `<text class="number" x="${px}" y="${y(ele[c.end]) - 6}">${i + 1}</text>`;
    lastLabel = px;
  }
  svg.innerHTML = `${grid}${area(0, ele.length - 1, "area")}${marks}<line class="cross" y1="${PAD.top - 6}" y2="${H - PAD.bottom}" visibility="hidden"/>`;
}

/** Trazado visto desde arriba, con el norte arriba y la misma escala en los dos ejes. */
function drawPlan() {
  const svg = $("plan");
  const shown = Boolean(route?.xy);
  svg.toggleAttribute("hidden", !shown);
  $("legend").hidden = !shown;
  planPoint = null;
  if (!shown) return;
  const { xy } = route;
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  if (!width) return;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [px, py] of xy) {
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  const margin = 18;
  const k = Math.min((width - 2 * margin) / Math.max(1, maxX - minX), (height - 2 * margin) / Math.max(1, maxY - minY));
  planPoint = (i) => [
    width / 2 + (xy[i][0] - (minX + maxX) / 2) * k,
    height / 2 - (xy[i][1] - (minY + maxY) / 2) * k,
  ];
  const line = (from, to, cls) => {
    const points = [];
    const every = Math.max(1, Math.floor(xy.length / 3000));
    for (let i = from; i < to; i += every) points.push(planPoint(i));
    points.push(planPoint(to));
    return `<polyline class="${cls}" points="${points.map((p) => p.map((n) => n.toFixed(1)).join()).join(" ")}"/>`;
  };
  const dot = (i, cls, r) => {
    const [cx, cy] = planPoint(i);
    return `<circle class="${cls}" cx="${cx}" cy="${cy}" r="${r}"/>`;
  };
  const last = xy.length - 1;
  const climbs = findClimbs(route);
  svg.innerHTML =
    line(0, last, "track") +
    climbs.map((c) => line(c.start, c.end, "climb")).join("") +
    dot(last, "finish", 8) +
    dot(0, "start", 6) +
    climbs
      .map((c, i) => {
        const [tx, ty] = planPoint(c.end);
        return `<text x="${tx + (tx > width - 26 ? -16 : 8)}" y="${ty + 4}">${i + 1}</text>`;
      })
      .join("") +
    `<circle class="here" r="7" visibility="hidden"/>`;
}

function showTip(event) {
  if (!result || !scale) return;
  const { ele, stepM } = route;
  const rel = event.clientX - $("profile").getBoundingClientRect().left;
  const t = (rel - PAD.left) / (scale.width - PAD.left - PAD.right);
  const i = Math.round(Math.min(1, Math.max(0, t)) * (ele.length - 1));
  const j = Math.min(i, ele.length - 2);
  const grade = ((ele[j + 1] - ele[j]) / stepM) * 100;
  const px = scale.x(i);
  const cross = document.querySelector(".cross");
  cross.setAttribute("x1", px);
  cross.setAttribute("x2", px);
  cross.setAttribute("visibility", "visible");
  const here = document.querySelector("#plan .here");
  if (here && planPoint) {
    const [cx, cy] = planPoint(i);
    here.setAttribute("cx", cx);
    here.setAttribute("cy", cy);
    here.setAttribute("visibility", "visible");
  }
  const tip = $("tip");
  tip.innerHTML = `<strong>${formatDuration(result.time[i])}</strong> · km ${num((i * stepM) / 1000, 1)}<br>${num(ele[i])} m · ${num(grade, 1)} % · ${num(result.speed[i])} km/h`;
  tip.hidden = false;
  const left = px > scale.width / 2 ? px - tip.offsetWidth - 8 : px + 8;
  tip.style.left = `${Math.max(0, left)}px`;
}

function hideTip() {
  $("tip").hidden = true;
  for (const mark of document.querySelectorAll(".cross, .here")) mark.setAttribute("visibility", "hidden");
}

function showRoute() {
  document.body.classList.toggle("has-route", Boolean(route));
  $("empty").hidden = Boolean(route);
  $("route").hidden = !route;
  $("open").textContent = route ? "Abrir otra ruta" : "Abrir archivo GPX";
  if (route) {
    $("route-name").textContent = route.name;
    $("route-line").textContent = `${num(route.distanceM / 1000, 1)} km · ${num(route.gain)} m de subida`;
  }
  calculate();
  drawPlan();
  drawProfile();
}

async function openFile(file) {
  if (!file) return;
  let next;
  try {
    if (file.size > MAX_FILE_BYTES) next = { ok: false, error: "El archivo es demasiado grande." };
    else {
      const parsed = parseGpx(await file.text());
      next = parsed.ok ? buildRoute(parsed) : parsed;
    }
  } catch {
    next = { ok: false, error: "No se pudo leer el archivo." };
  }
  $("file-error").hidden = next.ok;
  $("file-error").textContent = next.error ?? "";
  if (!next.ok) return;
  route = next;
  save();
  showRoute();
  window.scrollTo({ top: 0 });
}

load();
buildFields();
showRoute();

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  document.activeElement?.blur();
});
$("open").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", (event) => {
  openFile(event.target.files[0]);
  event.target.value = "";
});
$("profile").addEventListener("pointermove", showTip);
$("profile").addEventListener("pointerdown", showTip);
$("profile").addEventListener("pointerleave", (event) => event.pointerType === "mouse" && hideTip());
// En iOS la barra de direcciones cambia solo la altura al desplazar: ahí no hay que redibujar.
let lastWidth = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth === lastWidth) return;
  lastWidth = window.innerWidth;
  hideTip();
  drawPlan();
  drawProfile();
});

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
