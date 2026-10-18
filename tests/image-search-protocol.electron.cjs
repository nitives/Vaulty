// Exercise Chromium's real CORS checks; Node fetch and mocked handlers cannot do that.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  registerProtocolScheme,
  registerProtocolHandler,
} = require("../apps/desktop/dist/lib/protocol");

const profile = fs.mkdtempSync(
  path.join(os.tmpdir(), "vaulty-image-search-test-"),
);
app.setPath("userData", profile);
const vault = path.join(profile, "vault");
fs.mkdirSync(path.join(vault, "images"), { recursive: true });
fs.writeFileSync(
  path.join(profile, "settings.json"),
  JSON.stringify({ vaultyDataPath: vault }),
);
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
  "base64",
);
fs.writeFileSync(path.join(vault, "images", "search image.png"), image);
fs.writeFileSync(path.join(vault, "private.txt"), "outside allowed folders");
registerProtocolScheme();

let window;
let server;
const timeout = setTimeout(
  () => finish(new Error("Image protocol test timed out")),
  20000,
);
let finished = false;
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  window?.destroy();
  server?.close();
  if (error) console.error(error);
  else
    console.log(
      "PASS: renderer and worker can fetch local search images; missing and forbidden files return HTTP errors.",
    );
  app.exit(error ? 1 : 0);
}
process.on("exit", () => fs.rmSync(profile, { recursive: true, force: true }));

app
  .whenReady()
  .then(async () => {
    app.dock?.hide();
    registerProtocolHandler();
    server = http.createServer((request, response) => {
      if (request.url === "/worker.js") {
        response.setHeader("Content-Type", "application/javascript");
        response.end(`onmessage = async ({ data: url }) => {
        try {
          const response = await fetch(url);
          const blob = await response.blob();
          postMessage({ status: response.status, type: blob.type, size: blob.size });
        } catch (error) { postMessage({ error: error.message }); }
      };`);
      } else {
        response.setHeader("Content-Type", "text/html");
        response.end(
          "<!doctype html><title>Image search protocol test</title>",
        );
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    await window.loadURL(`http://127.0.0.1:${server.address().port}`);
    const result = await window.webContents.executeJavaScript(`(async () => {
    const url = 'vaulty-image://images/search%20image.png';
    const response = await fetch(url);
    const blob = await response.blob();
    const worker = new Worker('/worker.js');
    const fromWorker = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = reject;
      worker.postMessage(url);
    });
    worker.terminate();
    const range = await fetch(url, { headers: { Range: 'bytes=0-7' } });
    return {
      status: response.status, type: blob.type, size: blob.size, fromWorker,
      missing: (await fetch('vaulty-image://images/missing.png')).status,
      forbidden: (await fetch('vaulty-image://private.txt')).status,
      invalidRange: (await fetch(url, { headers: { Range: 'bytes=9999-' } })).status,
      range: { status: range.status, size: (await range.blob()).size },
    };
  })()`);
    assert.equal(result.status, 200);
    assert.equal(result.type, "image/png");
    assert.equal(result.size, image.length);
    assert.deepEqual(result.fromWorker, {
      status: 200,
      type: "image/png",
      size: image.length,
    });
    assert.equal(result.missing, 404);
    assert.equal(result.forbidden, 404);
    assert.equal(result.invalidRange, 416);
    assert.deepEqual(result.range, { status: 206, size: 8 });
    finish();
  })
  .catch(finish);
