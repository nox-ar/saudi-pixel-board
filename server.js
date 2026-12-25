#!/usr/bin/env node
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { WebSocketServer } = require("ws");

const WIDTH = 160;
const HEIGHT = 120;
const SIZE = WIDTH * HEIGHT;
const EMPTY = 255;

const PALETTE = [
  "#006C35", // 0 Saudi green
  "#22C55E", // 1 bright green
  "#0B3D2E", // 2 deep green
  "#047857", // 3 Al-Ahli emerald
  "#86EFAC", // 4 mint
  "#0052CC", // 5 Al-Hilal blue
  "#1E3A8A", // 6 navy
  "#38BDF8", // 7 sky
  "#06B6D4", // 8 cyan
  "#FACC15", // 9 Al-Nassr gold
  "#EAB308", // 10 gold
  "#111111", // 11 Al-Ittihad black
  "#000000", // 12 black
  "#FFFFFF", // 13 white
  "#D1D5DB", // 14 light gray
  "#6B7280", // 15 gray
  "#DC2626", // 16 red
  "#F97316", // 17 orange
  "#7C3AED", // 18 purple
  "#EC4899", // 19 pink
  "#FB7185", // 20 rose
  "#D6B48A", // 21 sand
  "#F5E6C8", // 22 beige
  "#92400E", // 23 brown
];

const CITIES = [
  "الرياض",
  "جدة",
  "الشرقية",
  "مكة",
  "المدينة",
  "القصيم",
  "عسير",
  "حائل",
  "تبوك",
  "جازان",
  "نجران",
  "الباحة",
  "الجوف",
  "خارج السعودية",
];
const CITY_SET = new Set(CITIES);

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const COOLDOWN_MS = Math.max(0, Number(process.env.COOLDOWN_MS ?? 3000) || 0);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const SAVE_DEBOUNCE_MS = 2000;

const GREEN = 0;
const WHITE = 13;

/** Stylized palm + crossed swords, white on Saudi green. */
const EMBLEM = [
  "...........W...........",
  "..........WWW..........",
  ".....W....WWW....W.....",
  "....WWW...WWW...WWW....",
  "...WW.WW..WWW..WW.WW...",
  "..WW...WW.WWW.WW...WW..",
  ".WW.....WWWWW.....WW...",
  "WW...W...WWW...W...WW..",
  "W...WWW..WWW..WWW...W..",
  ".....WWW.WWW.WWW.......",
  "......WWWWWWWWW........",
  "........WWWWW..........",
  ".........WWW...........",
  ".........WWW...........",
  ".........WWW...........",
  "........WWWWW..........",
  ".......WWWWWWW.........",
  ".......................",
  ".......................",
  "WW...................WW",
  ".WW.................WW.",
  "..WW...............WW..",
  "...WW.............WW...",
  "....WW...........WW....",
  ".....WW.........WW.....",
  "......WW.......WW......",
  ".......WW.....WW.......",
  "........WW...WW........",
  ".........WW.WW.........",
  "..........WWW..........",
  "..........WWW..........",
  ".........WW.WW.........",
  "........WW...WW........",
  ".......WW.....WW.......",
  "......WWW.....WWW......",
  ".....WW.........WW.....",
  ".......................",
];

const FLAG_W = 56;
const FLAG_H = 42;

function seedBoard(colors) {
  colors.fill(EMPTY);
  const ox = Math.floor((WIDTH - FLAG_W) / 2);
  const oy = Math.floor((HEIGHT - FLAG_H) / 2);
  for (let y = 0; y < FLAG_H; y++) {
    for (let x = 0; x < FLAG_W; x++) {
      colors[(oy + y) * WIDTH + (ox + x)] = GREEN;
    }
  }
  const ew = EMBLEM[0].length;
  const eh = EMBLEM.length;
  const ex = ox + Math.floor((FLAG_W - ew) / 2);
  const ey = oy + Math.floor((FLAG_H - eh) / 2);
  for (let y = 0; y < eh; y++) {
    const row = EMBLEM[y];
    for (let x = 0; x < ew; x++) {
      if (row[x] === "W") colors[(ey + y) * WIDTH + (ex + x)] = WHITE;
    }
  }
}

function emptyState() {
  const colors = new Uint8Array(SIZE);
  seedBoard(colors);
  return {
    colors,
    meta: new Array(SIZE).fill(null),
    cityCounts: Object.create(null),
    totalPixels: 0,
  };
}

let state = emptyState();
let dirty = false;
let saveTimer = null;
let saving = false;
let saveAgain = false;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function serialize() {
  const meta = {};
  for (let i = 0; i < SIZE; i++) {
    if (state.meta[i]) meta[i] = state.meta[i];
  }
  return JSON.stringify({
    version: 1,
    width: WIDTH,
    height: HEIGHT,
    colors: Buffer.from(state.colors).toString("base64"),
    meta,
    cityCounts: state.cityCounts,
    totalPixels: state.totalPixels,
  });
}

function writeAtomicSync() {
  ensureDataDir();
  const tmp = STATE_FILE + "." + process.pid + ".tmp";
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, serialize());
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, STATE_FILE);
  dirty = false;
}

function scheduleSave() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushAsync().catch((err) => console.error("save failed", err));
  }, SAVE_DEBOUNCE_MS);
  if (saveTimer.unref) saveTimer.unref();
}

async function flushAsync() {
  if (!dirty) return;
  if (saving) {
    saveAgain = true;
    return;
  }
  saving = true;
  try {
    ensureDataDir();
    const tmp = STATE_FILE + "." + process.pid + ".tmp";
    const payload = serialize();
    await fs.promises.writeFile(tmp, payload);
    await fs.promises.rename(tmp, STATE_FILE);
    dirty = false;
  } finally {
    saving = false;
    if (saveAgain) {
      saveAgain = false;
      if (dirty) scheduleSave();
    }
  }
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      state = emptyState();
      writeAtomicSync();
      console.log("Seeded starter board at", STATE_FILE);
      return;
    }
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    const colors = Buffer.from(String(raw.colors || ""), "base64");
    if (colors.length !== SIZE || raw.width !== WIDTH || raw.height !== HEIGHT) {
      throw new Error("saved state has unexpected dimensions");
    }
    const next = emptyState();
    next.colors = new Uint8Array(colors);
    next.totalPixels = Number(raw.totalPixels) || 0;
    next.cityCounts = Object.create(null);
    if (raw.cityCounts && typeof raw.cityCounts === "object") {
      for (const [city, count] of Object.entries(raw.cityCounts)) {
        if (CITY_SET.has(city) && Number.isFinite(count) && count > 0) {
          next.cityCounts[city] = Math.floor(count);
        }
      }
    }
    if (raw.meta && typeof raw.meta === "object") {
      for (const [key, value] of Object.entries(raw.meta)) {
        const i = Number(key);
        if (!Number.isInteger(i) || i < 0 || i >= SIZE || !value) continue;
        next.meta[i] = {
          user: sanitizeName(value.user),
          city: CITY_SET.has(value.city) ? value.city : "خارج السعودية",
          ts: Number(value.ts) || 0,
        };
      }
    }
    state = next;
    console.log("Loaded board from", STATE_FILE);
  } catch (err) {
    console.error("Could not load state, starting from starter board:", err.message);
    state = emptyState();
  }
}

function sanitizeName(input) {
  let s = String(input ?? "");
  s = s.replace(/[\u0000-\u001F\u007F]/g, "");
  s = s.replace(/[<>&"'`\\]/g, "");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > 20) s = s.slice(0, 20);
  return s || "زائر";
}

function sanitizeCity(input) {
  const s = String(input ?? "").trim();
  return CITY_SET.has(s) ? s : null;
}

function topCities(limit = 14) {
  return CITIES.map((city) => ({ city, count: state.cityCounts[city] || 0 }))
    .sort((a, b) => b.count - a.count || CITIES.indexOf(a.city) - CITIES.indexOf(b.city))
    .slice(0, limit);
}

function paintedCount() {
  let n = 0;
  for (let i = 0; i < SIZE; i++) if (state.colors[i] !== EMPTY) n++;
  return n;
}

const clients = new Set();
const cooldowns = new Map();

function onlineCount() {
  let n = 0;
  for (const ws of clients) if (ws.readyState === 1) n++;
  return n;
}

function clientIp(req) {
  const xf = req.headers["x-forwarded-for"];
  if (typeof xf === "string" && xf.trim()) return xf.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

function cooldownKey(session, ip) {
  if (typeof session === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(session)) {
    return "s:" + session;
  }
  return "ip:" + ip;
}

function remainingCooldown(key, now) {
  const last = cooldowns.get(key);
  if (!last) return 0;
  const left = COOLDOWN_MS - (now - last);
  return left > 0 ? left : 0;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, ts] of cooldowns) {
    if (now - ts > Math.max(COOLDOWN_MS, 1000) * 4) cooldowns.delete(key);
  }
}, 60_000).unref();

function snapshotBuffer() {
  const header = 16;
  const buf = Buffer.alloc(header + SIZE);
  buf.writeUInt8(0x53, 0); // S
  buf.writeUInt8(0x50, 1); // P
  buf.writeUInt8(1, 2); // version
  buf.writeUInt8(1, 3); // snapshot
  buf.writeUInt16LE(WIDTH, 4);
  buf.writeUInt16LE(HEIGHT, 6);
  buf.writeUInt32LE(state.totalPixels >>> 0, 8);
  buf.writeUInt16LE(Math.min(onlineCount(), 65535), 12);
  buf.writeUInt16LE(Math.min(COOLDOWN_MS, 65535), 14);
  Buffer.from(state.colors).copy(buf, header);
  return buf;
}

function metaPayload() {
  const meta = {};
  for (let i = 0; i < SIZE; i++) {
    if (state.meta[i]) meta[i] = state.meta[i];
  }
  return {
    type: "meta",
    width: WIDTH,
    height: HEIGHT,
    palette: PALETTE,
    cities: CITIES,
    cooldownMs: COOLDOWN_MS,
    totalPixels: state.totalPixels,
    painted: paintedCount(),
    online: onlineCount(),
    topCities: topCities(),
    meta,
  };
}

function publicState() {
  const meta = {};
  for (let i = 0; i < SIZE; i++) {
    if (state.meta[i]) meta[i] = state.meta[i];
  }
  return {
    width: WIDTH,
    height: HEIGHT,
    palette: PALETTE,
    cities: CITIES,
    empty: EMPTY,
    colors: Buffer.from(state.colors).toString("base64"),
    meta,
    totalPixels: state.totalPixels,
    painted: paintedCount(),
    online: onlineCount(),
    topCities: topCities(),
    cooldownMs: COOLDOWN_MS,
  };
}

function broadcast(obj, except) {
  const data = JSON.stringify(obj);
  for (const ws of clients) {
    if (ws !== except && ws.readyState === 1) ws.send(data);
  }
}

function broadcastAll(obj) {
  broadcast(obj, null);
}

function sendJson(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function applyPixel({ x, y, color, user, city }) {
  const i = y * WIDTH + x;
  state.colors[i] = color;
  const ts = Date.now();
  state.meta[i] = { user, city, ts };
  state.totalPixels += 1;
  state.cityCounts[city] = (state.cityCounts[city] || 0) + 1;
  scheduleSave();
  return { i, ts };
}

function resetBoard() {
  state = emptyState();
  cooldowns.clear();
  dirty = true;
  writeAtomicSync();
  const snap = snapshotBuffer();
  const meta = metaPayload();
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    ws.send(snap);
    sendJson(ws, meta);
    sendJson(ws, { type: "reset" });
  }
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "16kb" }));

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    online: onlineCount(),
    totalPixels: state.totalPixels,
  });
});

app.get("/api/state", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(publicState());
});

app.get("/api/palette", (_req, res) => {
  res.json({ palette: PALETTE, cities: CITIES, width: WIDTH, height: HEIGHT, cooldownMs: COOLDOWN_MS });
});

app.post("/api/admin/reset", (req, res) => {
  if (!ADMIN_KEY) {
    res.status(404).json({ error: "disabled" });
    return;
  }
  const header = req.get("x-admin-key") || "";
  const auth = req.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const provided = header || bearer;
  const a = Buffer.from(provided);
  const b = Buffer.from(ADMIN_KEY);
  const ok = a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
  if (!ok) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  resetBoard();
  res.json({ status: "ok", reset: true });
});

app.use(express.static(path.join(__dirname, "public"), {
  extensions: ["html"],
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
  },
}));

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.status(404).send("Not found");
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });

server.on("upgrade", (req, socket, head) => {
  const url = req.url || "";
  if (url.split("?")[0] !== "/ws" && url.split("?")[0] !== "/") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.ip = clientIp(req);
  ws.session = null;
  clients.add(ws);

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  try {
    ws.send(snapshotBuffer());
    sendJson(ws, metaPayload());
  } catch (err) {
    console.error("snapshot failed", err);
  }
  broadcastAll({ type: "online", count: onlineCount() });

  ws.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      sendJson(ws, { type: "error", code: "bad_json" });
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "hello") {
      if (typeof msg.session === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(msg.session)) {
        ws.session = msg.session;
      }
      return;
    }

    if (msg.type === "ping") {
      sendJson(ws, { type: "pong", t: Date.now() });
      return;
    }

    if (msg.type !== "place") {
      sendJson(ws, { type: "error", code: "unknown_type" });
      return;
    }

    const x = Number(msg.x);
    const y = Number(msg.y);
    const color = Number(msg.color);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) {
      sendJson(ws, { type: "error", code: "bad_coords" });
      return;
    }
    if (!Number.isInteger(color) || color < 0 || color >= PALETTE.length) {
      sendJson(ws, { type: "error", code: "bad_color" });
      return;
    }
    const city = sanitizeCity(msg.city);
    if (!city) {
      sendJson(ws, { type: "error", code: "bad_city" });
      return;
    }
    const user = sanitizeName(msg.user);
    if (typeof msg.session === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(msg.session)) {
      ws.session = msg.session;
    }

    const now = Date.now();
    const key = cooldownKey(ws.session || msg.session, ws.ip);
    const left = remainingCooldown(key, now);
    if (left > 0) {
      sendJson(ws, { type: "cooldown", remainingMs: Math.ceil(left), cooldownMs: COOLDOWN_MS });
      return;
    }
    cooldowns.set(key, now);

    const placed = applyPixel({ x, y, color, user, city });
    const event = {
      type: "pixel",
      x,
      y,
      color,
      user,
      city,
      ts: placed.ts,
      totalPixels: state.totalPixels,
      topCities: topCities(),
    };
    broadcastAll(event);
    sendJson(ws, { type: "placed", x, y, color, cooldownMs: COOLDOWN_MS, ts: placed.ts });
  });

  ws.on("close", () => {
    clients.delete(ws);
    broadcastAll({ type: "online", count: onlineCount() });
  });

  ws.on("error", () => {
    clients.delete(ws);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      clients.delete(ws);
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000);
heartbeat.unref();

loadState();

server.listen(PORT, HOST, () => {
  console.log("لوحة بيكسل السعودية listening on http://" + HOST + ":" + PORT);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("Shutting down on", signal);
  try {
    if (saveTimer) clearTimeout(saveTimer);
    if (dirty) writeAtomicSync();
  } catch (err) {
    console.error("flush failed", err);
  }
  for (const ws of clients) {
    try { ws.close(1001, "server shutdown"); } catch { /* ignore */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
