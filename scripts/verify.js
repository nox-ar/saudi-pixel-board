#!/usr/bin/env node
"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const WebSocket = require("ws");

const ROOT = path.join(__dirname, "..");
const PORT = 3456;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "spb-verify-"));

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function request(method, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: PORT, path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode, body, json });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function startServer(extraEnv = {}) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_DIR, COOLDOWN_MS: "3000", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  child.log = () => log;
  return child;
}

async function waitHealth(child, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) throw new Error("server exited early:\n" + child.log());
    try {
      const res = await request("GET", "/health");
      if (res.status === 200) return res;
    } catch {}
    await sleep(100);
  }
  throw new Error("health timeout:\n" + child.log());
}

function stopServer(child, signal = "SIGTERM") {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill(signal);
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 4000);
  });
}

function connectClient(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:" + PORT + "/ws");
    ws.binaryType = "nodebuffer";
    const inbox = [];
    const waiters = [];
    ws.on("message", (data, isBinary) => {
      const msg = isBinary || Buffer.isBuffer(data) && data[0] === 0x53
        ? { binary: true, data: Buffer.from(data) }
        : JSON.parse(String(data));
      const idx = waiters.findIndex((w) => w.pred(msg));
      if (idx >= 0) {
        const [w] = waiters.splice(idx, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        inbox.push(msg);
      }
    });
    ws.waitFor = (pred, timeout = 4000) => new Promise((res, rej) => {
      const idx = inbox.findIndex(pred);
      if (idx >= 0) return res(inbox.splice(idx, 1)[0]);
      const timer = setTimeout(() => rej(new Error(name + " timeout waiting for message")), timeout);
      waiters.push({ pred, resolve: res, timer });
    });
    ws.on("open", () => resolve(ws));
    ws.on("error", reject);
  });
}

function assert(cond, message) {
  if (!cond) throw new Error("ASSERT: " + message);
  console.log("ok  -", message);
}

(async () => {
  let child = startServer();
  const results = [];
  try {
    const health = await waitHealth(child);
    assert(health.status === 200 && health.json.status === "ok", "GET /health returns 200 ok");
    assert(typeof health.json.online === "number" && typeof health.json.totalPixels === "number", "/health includes online and totalPixels");

    const state = await request("GET", "/api/state");
    assert(state.status === 200, "GET /api/state returns 200");
    assert(state.json.width === 160 && state.json.height === 120, "board is 160x120");
    const colors = Buffer.from(state.json.colors, "base64");
    assert(colors.length === 160 * 120, "state colors length is 19200");
    let green = 0, white = 0, empty = 0;
    for (const c of colors) {
      if (c === 0) green++;
      else if (c === 13) white++;
      else if (c === 255) empty++;
    }
    assert(green > 500 && white > 40 && empty > 10000, "starter centerpiece seeded (green flag + white emblem)");

    const admin = await request("POST", "/api/admin/reset");
    assert(admin.status === 404, "admin reset disabled when ADMIN_KEY is unset");

    const a = await connectClient("A");
    const b = await connectClient("B");
    const snapA = await a.waitFor((m) => m.binary);
    const snapB = await b.waitFor((m) => m.binary);
    assert(snapA.data.length === 16 + 19200 && snapB.data.length === 16 + 19200, "both clients receive binary full-board snapshot");
    const metaA = await a.waitFor((m) => m.type === "meta");
    await b.waitFor((m) => m.type === "meta");
    assert(Array.isArray(metaA.topCities), "meta message includes topCities");

    a.send(JSON.stringify({ type: "hello", session: "session-aaaa-1111" }));
    b.send(JSON.stringify({ type: "hello", session: "session-bbbb-2222" }));

    const online = await a.waitFor((m) => m.type === "online" && m.count >= 2);
    assert(online.count >= 2, "online count broadcasts when sockets connect");

    a.send(JSON.stringify({
      type: "place", x: 4, y: 5, color: 9,
      user: "<script>فهد<\/script>", city: "الرياض", session: "session-aaaa-1111",
    }));
    const pixB = await b.waitFor((m) => m.type === "pixel");
    const pixA = await a.waitFor((m) => m.type === "pixel");
    assert(pixB.x === 4 && pixB.y === 5 && pixB.color === 9, "client B receives client A pixel broadcast");
    assert(pixA.x === 4 && pixA.y === 5, "client A receives its own pixel broadcast");
    assert(!String(pixB.user).includes("<") && !String(pixB.user).includes(">"), "nickname is sanitized");
    assert(pixB.city === "الرياض" && pixB.totalPixels >= 1, "pixel event includes city and totalPixels");
    assert(Array.isArray(pixB.topCities), "pixel event includes topCities");

    a.send(JSON.stringify({
      type: "place", x: 6, y: 6, color: 5,
      user: "فهد", city: "الرياض", session: "session-aaaa-1111",
    }));
    const cooled = await a.waitFor((m) => m.type === "cooldown");
    assert(cooled.remainingMs > 0 && cooled.remainingMs <= 3000, "cooldown enforced with remainingMs");

    b.send(JSON.stringify({
      type: "place", x: 8, y: 7, color: 5,
      user: "سارة", city: "جدة", session: "session-bbbb-2222",
    }));
    const pixFromB = await a.waitFor((m) => m.type === "pixel" && m.x === 8 && m.y === 7);
    assert(pixFromB.user === "سارة" && pixFromB.city === "جدة", "client A receives client B pixel broadcast");

    a.send(JSON.stringify({ type: "place", x: 999, y: 1, color: 1, user: "x", city: "الرياض", session: "session-cccc-3333" }));
    const bad = await a.waitFor((m) => m.type === "error");
    assert(bad.code === "bad_coords", "out-of-range coordinates rejected");

    const before = await request("GET", "/api/state");
    const totalBefore = before.json.totalPixels;
    assert(totalBefore >= 2, "totalPixels increased after placements");

    a.close();
    b.close();
    await stopServer(child, "SIGTERM");

    const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "state.json"), "utf8"));
    assert(saved.totalPixels === totalBefore, "state flushed to disk on SIGTERM");

    child = startServer();
    await waitHealth(child);
    const after = await request("GET", "/api/state");
    const colorsAfter = Buffer.from(after.json.colors, "base64");
    assert(after.json.totalPixels === totalBefore, "totalPixels persists across restart");
    assert(colorsAfter[5 * 160 + 4] === 9, "placed pixel persists across restart");
    assert(colorsAfter[7 * 160 + 8] === 5, "second placed pixel persists across restart");
    assert(after.json.meta[String(5 * 160 + 4)].city === "الرياض", "pixel metadata persists across restart");
    const riyadh = after.json.topCities.find((c) => c.city === "الرياض");
    const jeddah = after.json.topCities.find((c) => c.city === "جدة");
    assert(riyadh && riyadh.count >= 1 && jeddah && jeddah.count >= 1, "city leaderboard persists across restart");

    const page = await request("GET", "/");
    assert(page.status === 200 && page.body.includes("لوحة بيكسل السعودية"), "static Arabic page is served");

    console.log("\nAll verification checks passed.");
  } catch (err) {
    console.error("\nVerification failed:", err.message);
    if (child) console.error(child.log());
    process.exitCode = 1;
  } finally {
    if (child) await stopServer(child, "SIGTERM");
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }
})();
