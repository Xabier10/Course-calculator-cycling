/* Prueba en navegador real (Chromium, tamaño iPhone). Ejecuta: npm run test:e2e */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium, devices } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = process.env.SHOTS;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };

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
      assert.ok(!(await page.isVisible("#result")));
      await shot("vacia");
    });
    await step("un archivo que no es GPX da un aviso", async () => {
      await open("x.txt", "hola");
      await page.waitForSelector("#file-error:visible");
    });
    await step("abre un GPX y da tiempo, perfil y puertos", async () => {
      await open("ruta.gpx", sampleGpx());
      await page.waitForSelector("#result:visible");
      assert.ok(!(await page.isVisible("#file-error")));
      assert.equal(await page.textContent("#route-name"), "Ruta de prueba <b>");
      assert.match(await page.textContent("#route-line"), /^60,0 km/);
      assert.equal(await page.locator("#climb-list li").count(), 2);
      assert.equal(await page.locator(".area-climb").count(), 2);
      assert.equal(await page.locator("#plan .climb").count(), 2);
      await shot("ruta");
    });
    await step("más potencia baja el tiempo; la cubierta cambia el Crr", async () => {
      const before = await seconds();
      await page.fill("#powerW", "250");
      const faster = await seconds();
      assert.ok(faster < before);
      await page.selectOption("#tyre", "ordu-dk");
      assert.equal(await page.inputValue("#crr"), "0,00561");
      assert.ok((await seconds()) > faster);
      await page.fill("#crr", "0,004");
      assert.equal(await page.inputValue("#tyre"), "manual");
    });
    await step("el deslizador y la casilla van juntos y el tiempo queda a la vista", async () => {
      const before = await seconds();
      await page.locator("#riderMassKg-range").fill("65");
      assert.equal(await page.inputValue("#riderMassKg"), "65");
      assert.ok((await seconds()) < before);
      await page.fill("#riderMassKg", "80");
      await page.locator("#crr").scrollIntoViewIfNeeded();
      await page.locator("#climbs").scrollIntoViewIfNeeded();
      const box = await page.locator("#result").boundingBox();
      assert.ok(box.y >= 0 && box.y < 60, `tiempo en y=${box.y}`);
    });
    await step("un dato vacío avisa y oculta el tiempo", async () => {
      await page.fill("#cda", "");
      await page.waitForSelector("#error:visible");
      assert.ok(!(await page.isVisible("#result")));
      await page.fill("#cda", "0,30");
      await page.waitForSelector("#result:visible");
    });
    await step("tocar el perfil muestra ese punto", async () => {
      await page.locator("#profile").tap({ position: { x: 200, y: 80 } });
      assert.match(await page.textContent("#tip"), /km\/h/);
      assert.equal(await page.getAttribute("#plan .here", "visibility"), "visible");
      await page.waitForTimeout(500); assert.ok(await page.isVisible("#tip")); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "detalle.png") });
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
    await step("no se sale por los lados y el modo oscuro carga", async () => {
      await page.setViewportSize({ width: 320, height: 640 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.emulateMedia({ colorScheme: "dark" });
      await shot("oscuro");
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
