/* Prueba en navegador real (Chromium, tamaño iPhone). Ejecuta: npm run test:e2e */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium, devices } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = process.env.SHOTS;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2" };

/** Ruta inventada de 60 km con dos puertos y ondulaciones. */
function sampleGpx() {
  let ele = 60;
  let out = "";
  for (let i = 0; i <= 1200; i++) {
    const km = i * 0.05;
    out += `<trkpt lat="${(0.086 * Math.sin((2 * Math.PI * i) / 1201)).toFixed(6)}" lon="${(0.086 * Math.cos((2 * Math.PI * i) / 1201)).toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`;
    const grade = km < 10 ? Math.sin(km * 2) * 1.5 : km < 18 ? 7 : km < 27 ? -6 : km < 38 ? Math.sin(km * 3) : km < 42 ? 5.5 : km < 47 ? -4.5 : 0;
    ele += grade * 0.5;
  }
  return `<?xml version="1.0"?><gpx version="1.1"><trk><name>Ruta de prueba &lt;b&gt;</name><trkseg>${out}</trkseg></trk></gpx>`;
}

/** La misma ruta, hecha a 25 km/h en llano y 12 subiendo, con 10 minutos de parada. */
function sampleRide() {
  let t = Date.UTC(2024, 0, 1);
  let i = 0;
  return sampleGpx().replace(/<\/ele>/g, () => {
    const km = i++ * 0.05;
    t += (50 / (((km > 10 && km < 18) || (km > 38 && km < 42) ? 12 : 25) / 3.6)) * 1000 + (i === 400 ? 600e3 : 0);
    return `</ele><time>${new Date(t).toISOString()}</time><extensions><power>150</power></extensions>`;
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  const file = path.join(ROOT, pathname === "/" ? "index.html" : pathname);
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "text/plain" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices["iPhone 13"] });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  const shotView = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const step = async (name, fn) => {
    await fn();
    console.log(`ok - ${name}`);
  };
  const open = (name, text) => page.setInputFiles("#file", { name, mimeType: "application/gpx+xml", buffer: Buffer.from(text) });
  const seconds = async () => {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return (await page.textContent("#time")).split(":").reduce((a, b) => a * 60 + Number(b), 0);
  };

  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await step("sin ruta explica cómo sacarla de Strava", async () => {
      assert.ok(await page.isVisible("#empty"));
      assert.ok(!(await page.isVisible("#time")));
      await shot("vacia");
    });
    await step("un archivo que no es GPX da un aviso", async () => {
      await open("x.txt", "hola");
      await page.waitForSelector("#file-error:visible");
    });
    await step("abre un GPX y da tiempo, perfil y puertos", async () => {
      await open("ruta.gpx", sampleGpx());
      await page.waitForSelector("#time:visible");
      assert.ok(!(await page.isVisible("#file-error")));
      assert.equal(await page.textContent("#route-name"), "Ruta de prueba <b>");
      assert.match(await page.textContent("#route-line"), /^60,0 km/);
      assert.equal(await page.locator("#tags button").count(), 2);
      assert.ok(!(await page.isVisible("#hills")) && !(await page.isVisible("#empty")));
      assert.equal(await page.locator("#climb-list li").count(), 2);
      assert.equal(await page.locator("#profile .climb").count(), 2);
      await shot("ruta");
    });
    await step("más potencia baja el tiempo; la cubierta cambia el Crr", async () => {
      const before = await seconds();
      await page.fill("#powerW", "250");
      const faster = await seconds();
      assert.ok(faster < before);
      await page.click('[data-tab="crr"]');
      const tyres = () => page.locator("#tyre option").allTextContents();
      assert.deepEqual(await tyres(), ["Ruedas de entrenar", "GP5000", "GP5000TT"]);
      await page.selectOption("#tyre", "training");
      assert.equal(await page.inputValue("#crr"), "0,0057");
      await shot("cubierta");
      assert.ok((await seconds()) > faster);
      await page.fill("#crr", "0,004");
      assert.equal(await page.inputValue("#tyre"), "manual");
      await page.selectOption("#tyre", "gp5000-tt");
      assert.equal(await page.inputValue("#crr"), "0,00252");
      assert.equal((await tyres()).length, 3);
      // Lo guardado con una cubierta retirada pasa a la de entrenar.
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        const data = JSON.parse(localStorage["calculadora-rutas"]);
        Object.assign(data.values, { tyre: "ordu-dk", crr: "0,00561" });
        localStorage["calculadora-rutas"] = JSON.stringify(data);
      });
      await page.reload();
      await page.waitForSelector("#time:visible");
      assert.equal(await page.inputValue("#tyre"), "training");
      assert.equal(await page.inputValue("#crr"), "0,0057");
    });
    await step("el deslizador y la casilla van juntos; dice cuánto ahorras", async () => {
      const before = await seconds();
      await page.click('[data-tab="riderMassKg"]');
      await page.locator("#riderMassKg-range").fill("65");
      assert.equal(await page.inputValue("#riderMassKg"), "65");
      assert.ok((await seconds()) < before);
      await page.waitForFunction(() => /^Con 1 kg menos ahorras \d/.test(document.querySelector("#saves").textContent));
      await page.fill("#riderMassKg", "80");
    });
    await step("al bajar, el tiempo sigue a la vista", async () => {
      await page.locator(".foot").scrollIntoViewIfNeeded();
      await page.waitForSelector("#mini:visible");
      assert.equal(await page.textContent("#mini-time"), await page.textContent("#time"));
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForSelector("#mini", { state: "hidden" });
    });
    await step("un dato vacío avisa y oculta el tiempo", async () => {
      await page.click('[data-tab="cda"]');
      await page.fill("#cda", "");
      await page.waitForSelector("#error:visible");
      assert.ok(!(await page.isVisible("#time")));
      await page.fill("#cda", "0,30");
      await page.waitForSelector("#time:visible");
    });
    await step("recorrer la ruta, girarla y verla desde arriba", async () => {
      await page.locator("#pos").fill("900");
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForSelector("#mini", { state: "hidden" });
      assert.match(await page.textContent("#here"), /^km 18,0, \d+ km\/h, \d:\d\d:\d\d$/);
      const tag = () => page.locator("#tags button").first().boundingBox();
      const before = await tag();
      const box = await page.locator("#relief").boundingBox();
      await page.mouse.move(100, box.y + box.height - 80);
      await page.mouse.down();
      await page.mouse.move(220, box.y + box.height - 80, { steps: 4 });
      await page.mouse.up();
      await seconds();
      const after = await tag();
      assert.ok(Math.hypot(after.x - before.x, after.y - before.y) > 10);
      await shotView("relieve");
      await page.click("#view");
      await page.waitForTimeout(600);
      await shotView("arriba");
      await page.click("#view");
      await page.waitForTimeout(600);
    });
    await step("tocar un puerto abre su cartel y se pasa al siguiente", async () => {
      await page.locator("#tags button").first().tap();
      await page.waitForSelector("#sign[open]");
      assert.equal(await page.textContent("#sign-title"), "Puerto 1");
      assert.equal(await page.locator("#sign-chart polygon").count(), 8);
      assert.ok(await page.isDisabled("#sign-prev"));
      await shotView("cartel");
      await page.click("#sign-next");
      assert.equal(await page.textContent("#sign-title"), "Puerto 2");
      const wide = await page.evaluate(() => [...document.querySelectorAll("#sign *")].some((n) => n.getBoundingClientRect().right > innerWidth + 1));
      assert.ok(!wide, "el cartel se sale por la derecha");
      await page.click("#sign-close");
      assert.ok(!(await page.isVisible("#sign")));
    });
    await step("sin cobertura sigue ahí, con la ruta y los datos", async () => {
      const before = await seconds();
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForTimeout(400);
      await context.setOffline(true);
      await page.reload();
      assert.equal(await seconds(), before);
      assert.equal(await page.inputValue("#powerW"), "250");
      await context.setOffline(false);
    });
    await step("analizar un entreno: avisa si es una ruta, y da vatios medios y por puerto", async () => {
      const before = await seconds();
      await page.click('[data-mode="ride"]');
      assert.ok(await page.isVisible("#empty-ride"));
      assert.equal(await page.locator("#tags button").count(), 0);
      assert.ok(!(await page.isVisible("#time")));
      await shot("entreno-vacio");
      await open("ruta.gpx", sampleGpx());
      await page.waitForSelector("#file-error:visible");
      assert.match(await page.textContent("#file-error"), /no un entrenamiento/);
      await open("entreno.gpx", sampleRide());
      await page.waitForSelector("#time:visible");
      const total = async () => (await seconds(), parseInt(await page.textContent("#time"), 10));
      const light = await total();
      assert.match(await page.textContent("#time"), /^\d+ W$/);
      assert.match(await page.textContent("#measured"), /150 W/);
      // La potencia constante que anuncia da, en la otra pestaña, el mismo tiempo.
      const constant = /(\d+) W/.exec(await page.textContent("#constant"))[1];
      const rideTime = /(\d+):(\d+):(\d+)$/.exec(await page.textContent("#route-line")).slice(1).reduce((a, b) => a * 60 + Number(b), 0);
      await page.click('[data-mode="plan"]');
      const planPower = await page.inputValue("#powerW");
      await page.fill("#powerW", constant);
      assert.ok(Math.abs((await seconds()) - rideTime) < 60, "las dos pestañas no coinciden");
      await page.fill("#powerW", planPower);
      await page.click('[data-mode="ride"]');
      assert.ok(!(await page.isVisible('[data-tab="powerW"]')) && !(await page.isVisible("#powerW")));
      assert.match(await page.textContent("#route-line"), /2:5[45]:\d\d$/, "la parada no cuenta");
      assert.match(await page.locator("#climb-list strong").first().textContent(), /^\d+ W$/);
      await page.fill("#riderMassKg", "95");
      assert.ok((await total()) > light);
      await page.fill("#riderMassKg", "80");
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForSelector("#mini", { state: "hidden" });
      await shotView("entreno");
      await page.locator("#tags button").first().tap();
      await page.waitForSelector("#sign[open]");
      assert.match(await page.textContent("#sign-time"), /^\d+ W$/);
      await shotView("entreno-cartel");
      const wide = await page.evaluate(() => [...document.querySelectorAll("#sign *")].some((n) => n.getBoundingClientRect().right > innerWidth + 1));
      assert.ok(!wide, "el cartel se sale por la derecha");
      await page.click("#sign-close");
      await page.reload();
      assert.equal(await total(), light);
      await page.setViewportSize({ width: 320, height: 640 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.setViewportSize({ width: 390, height: 664 });
      await page.click('[data-mode="plan"]');
      assert.equal(await seconds(), before);
    });
    await step("no se sale por los lados y el modo oscuro carga", async () => {
      await page.setViewportSize({ width: 320, height: 640 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.emulateMedia({ colorScheme: "dark" });
      await seconds();
      await shot("oscuro");
    });
    await step("en pantalla ancha, relieve y parámetros van lado a lado", async () => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 1200, height: 800 });
      await page.waitForTimeout(200);
      const stage = await page.locator("#stage").boundingBox();
      const form = await page.locator("#form").boundingBox();
      assert.ok(form.x >= stage.x + stage.width);
      await shotView("ancha");
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
