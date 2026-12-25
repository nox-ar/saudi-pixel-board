(() => {
  "use strict";

  const WIDTH = 160;
  const HEIGHT = 120;
  const SIZE = WIDTH * HEIGHT;
  const EMPTY = 255;
  const EMPTY_COLOR = "#EFEAE0";

  const PALETTE = [
    "#006C35", "#22C55E", "#0B3D2E", "#047857", "#86EFAC",
    "#0052CC", "#1E3A8A", "#38BDF8", "#06B6D4", "#FACC15",
    "#EAB308", "#111111", "#000000", "#FFFFFF", "#D1D5DB",
    "#6B7280", "#DC2626", "#F97316", "#7C3AED", "#EC4899",
    "#FB7185", "#D6B48A", "#F5E6C8", "#92400E",
  ];
  const COLOR_NAMES = [
    "أخضر السعودية", "أخضر فاتح", "أخضر غامق", "أخضر الأهلي", "نعناعي",
    "أزرق الهلال", "كحلي", "سماوي", "فيروزي", "أصفر النصر",
    "ذهبي", "أسود الاتحاد", "أسود", "أبيض", "رمادي فاتح",
    "رمادي", "أحمر", "برتقالي", "بنفسجي", "وردي",
    "وردي فاتح", "رملي", "بيج", "بني",
  ];
  const CITIES = [
    "الرياض", "جدة", "الشرقية", "مكة", "المدينة", "القصيم", "عسير",
    "حائل", "تبوك", "جازان", "نجران", "الباحة", "الجوف", "خارج السعودية",
  ];

  const canvas = document.getElementById("board");
  const ctx = canvas.getContext("2d", { alpha: false });
  const off = document.createElement("canvas");
  off.width = WIDTH;
  off.height = HEIGHT;
  const offCtx = off.getContext("2d", { alpha: false });
  const image = offCtx.createImageData(WIDTH, HEIGHT);

  const colors = new Uint8Array(SIZE);
  colors.fill(EMPTY);
  const meta = new Array(SIZE).fill(null);

  const view = { scale: 4, x: 0, y: 0, min: 1, max: 48 };
  let dpr = 1;
  let selected = null;
  let selectedColor = 0;
  let hover = null;
  let cooldownMs = 3000;
  let cooldownUntil = 0;
  let online = 0;
  let totalPixels = 0;
  let topCities = CITIES.map((city) => ({ city, count: 0 }));
  let socket = null;
  let reconnectTimer = null;
  let muted = localStorage.getItem("spb_muted") === "1";
  let audioCtx = null;
  let fittedOnce = false;
  let dirtyDraw = true;

  const identity = loadIdentity();

  const els = {
    onlineCount: document.getElementById("onlineCount"),
    identityName: document.getElementById("identityName"),
    identityCity: document.getElementById("identityCity"),
    identityBtn: document.getElementById("identityBtn"),
    palette: document.getElementById("palette"),
    placeBtn: document.getElementById("placeBtn"),
    placeFill: document.getElementById("placeFill"),
    placeLabel: document.getElementById("placeLabel"),
    inspector: document.getElementById("inspector"),
    inspXY: document.getElementById("inspXY"),
    inspWho: document.getElementById("inspWho"),
    toast: document.getElementById("toast"),
    backdrop: document.getElementById("backdrop"),
    identitySheet: document.getElementById("identitySheet"),
    leadSheet: document.getElementById("leadSheet"),
    nameInput: document.getElementById("nameInput"),
    cityGrid: document.getElementById("cityGrid"),
    leadList: document.getElementById("leadList"),
    leadOnline: document.getElementById("leadOnline"),
    leadTotal: document.getElementById("leadTotal"),
    muteBtn: document.getElementById("muteBtn"),
  };

  function loadIdentity() {
    let session = localStorage.getItem("spb_session");
    if (!session || !/^[A-Za-z0-9_-]{8,80}$/.test(session)) {
      session = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9_-]/g, "");
      localStorage.setItem("spb_session", session);
    }
    let name = localStorage.getItem("spb_name") || "";
    let city = localStorage.getItem("spb_city") || "الرياض";
    if (!CITIES.includes(city)) city = "الرياض";
    const seen = localStorage.getItem("spb_seen") === "1";
    return { session, name, city, seen };
  }

  function displayName() {
    return identity.name.trim() || "زائر";
  }

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const paletteRgb = PALETTE.map(hexToRgb);
  const emptyRgb = hexToRgb(EMPTY_COLOR);

  function paintPixel(i) {
    const c = colors[i];
    const rgb = c === EMPTY || c >= PALETTE.length ? emptyRgb : paletteRgb[c];
    const p = i * 4;
    image.data[p] = rgb[0];
    image.data[p + 1] = rgb[1];
    image.data[p + 2] = rgb[2];
    image.data[p + 3] = 255;
  }

  function repaintAll() {
    for (let i = 0; i < SIZE; i++) paintPixel(i);
    offCtx.putImageData(image, 0, 0);
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    if (!fittedOnce) fitBoard();
    else clampView();
    dirtyDraw = true;
  }

  function hudInsets() {
    const mobile = window.innerWidth <= 720;
    const top = mobile ? 222 : 184;
    const bottom = mobile ? 250 : 150;
    const side = mobile ? 12 : 78;
    return { top, bottom, side };
  }

  function fitBoard() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const pad = hudInsets();
    const availW = Math.max(120, w - pad.side * 2);
    const availH = Math.max(120, h - pad.top - pad.bottom);
    const scale = Math.min(availW / WIDTH, availH / HEIGHT);
    view.scale = scale;
    view.min = Math.max(0.6, scale * 0.55);
    view.max = Math.max(28, scale * 10);
    view.x = (w - WIDTH * scale) / 2;
    view.y = pad.top + (availH - HEIGHT * scale) / 2;
    fittedOnce = true;
    dirtyDraw = true;
  }

  function clampView() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    view.scale = Math.min(view.max, Math.max(view.min, view.scale));
    const bw = WIDTH * view.scale;
    const bh = HEIGHT * view.scale;
    const margin = 48;
    if (bw <= w) view.x = (w - bw) / 2;
    else view.x = Math.min(margin, Math.max(w - bw - margin, view.x));
    if (bh <= h) {
      const pad = hudInsets();
      const availH = h - pad.top - pad.bottom;
      view.y = pad.top + (availH - bh) / 2;
    } else {
      view.y = Math.min(margin, Math.max(h - bh - margin, view.y));
    }
  }

  function screenToPixel(sx, sy) {
    const x = Math.floor((sx - view.x) / view.scale);
    const y = Math.floor((sy - view.y) / view.scale);
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return null;
    return { x, y };
  }

  function zoomAt(sx, sy, factor) {
    const next = Math.min(view.max, Math.max(view.min, view.scale * factor));
    const wx = (sx - view.x) / view.scale;
    const wy = (sy - view.y) / view.scale;
    view.scale = next;
    view.x = sx - wx * next;
    view.y = sy - wy * next;
    clampView();
    dirtyDraw = true;
  }

  function drawReticle(px, py, time, strong) {
    const x = view.x + px * view.scale;
    const y = view.y + py * view.scale;
    const s = view.scale;
    const pulse = strong ? 1 + Math.sin(time / 220) * 0.08 : 1;
    const inset = Math.max(1, s * 0.08) * pulse;
    ctx.save();
    ctx.lineWidth = Math.max(1.5, Math.min(3, s * 0.12));
    ctx.strokeStyle = strong ? "#ffffff" : "rgba(255,255,255,0.7)";
    ctx.shadowColor = "rgba(22, 163, 74, 0.9)";
    ctx.shadowBlur = strong ? 10 : 0;
    const L = Math.max(4, s * 0.38);
    const x0 = x - inset;
    const y0 = y - inset;
    const x1 = x + s + inset;
    const y1 = y + s + inset;
    ctx.beginPath();
    ctx.moveTo(x0, y0 + L); ctx.lineTo(x0, y0); ctx.lineTo(x0 + L, y0);
    ctx.moveTo(x1 - L, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + L);
    ctx.moveTo(x1, y1 - L); ctx.lineTo(x1, y1); ctx.lineTo(x1 - L, y1);
    ctx.moveTo(x0 + L, y1); ctx.lineTo(x0, y1); ctx.lineTo(x0, y1 - L);
    ctx.stroke();
    if (strong) {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(34, 197, 94, 0.95)";
      ctx.lineWidth = 1.25;
      ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
    }
    ctx.restore();
  }

  function draw(time) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#090d16";
    ctx.fillRect(0, 0, w, h);

    const g = ctx.createRadialGradient(w / 2, h * 0.42, 40, w / 2, h * 0.45, Math.max(w, h) * 0.7);
    g.addColorStop(0, "rgba(16, 42, 32, 0.55)");
    g.addColorStop(1, "rgba(9, 13, 22, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const bw = WIDTH * view.scale;
    const bh = HEIGHT * view.scale;

    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.55)";
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 16;
    ctx.fillStyle = "#0b1220";
    roundRect(ctx, view.x - 8, view.y - 8, bw + 16, bh + 16, 10);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, WIDTH, HEIGHT, view.x, view.y, bw, bh);
    ctx.restore();

    if (view.scale >= 7) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(view.x, view.y, bw, bh);
      ctx.clip();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.10)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      const xStart = Math.max(0, Math.floor(-view.x / view.scale));
      const xEnd = Math.min(WIDTH, Math.ceil((w - view.x) / view.scale));
      const yStart = Math.max(0, Math.floor(-view.y / view.scale));
      const yEnd = Math.min(HEIGHT, Math.ceil((h - view.y) / view.scale));
      for (let x = xStart; x <= xEnd; x++) {
        const sx = Math.round(view.x + x * view.scale) + 0.5;
        ctx.moveTo(sx, view.y);
        ctx.lineTo(sx, view.y + bh);
      }
      for (let y = yStart; y <= yEnd; y++) {
        const sy = Math.round(view.y + y * view.scale) + 0.5;
        ctx.moveTo(view.x, sy);
        ctx.lineTo(view.x + bw, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(view.x + 0.5, view.y + 0.5, bw - 1, bh - 1);

    if (hover && (!selected || hover.x !== selected.x || hover.y !== selected.y)) {
      drawReticle(hover.x, hover.y, time, false);
    }
    if (selected) drawReticle(selected.x, selected.y, time, true);

    dirtyDraw = false;
  }

  function roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function loop(time) {
    if (dirtyDraw || selected) draw(time || 0);
    updateCooldownUi();
    requestAnimationFrame(loop);
  }

  function setSelected(pixel) {
    selected = pixel;
    updateInspector();
    updatePlaceEnabled();
    dirtyDraw = true;
  }

  function updateInspector() {
    if (!selected) {
      els.inspector.hidden = true;
      return;
    }
    const i = selected.y * WIDTH + selected.x;
    els.inspXY.textContent = "(" + selected.x + ", " + selected.y + ")";
    const m = meta[i];
    els.inspWho.replaceChildren();
    if (m && m.user) {
      const handle = document.createElement("bdi");
      handle.textContent = "@" + m.user;
      const sep = document.createTextNode(" • ");
      const city = document.createElement("bdi");
      city.textContent = m.city || "";
      els.inspWho.append(handle, sep, city);
    } else if (colors[i] !== EMPTY) {
      els.inspWho.textContent = "اللوحة الأساسية";
    } else {
      els.inspWho.textContent = "فارغ";
    }
    els.inspector.hidden = false;
  }

  function updatePlaceEnabled() {
    const cooling = Date.now() < cooldownUntil;
    els.placeBtn.disabled = !selected || cooling || !socket || socket.readyState !== 1;
  }

  function updateCooldownUi() {
    const now = Date.now();
    const left = cooldownUntil - now;
    if (left > 0) {
      const done = 1 - left / cooldownMs;
      els.placeFill.style.width = Math.max(0, Math.min(100, done * 100)) + "%";
      els.placeLabel.textContent = "انتظر " + (left / 1000).toFixed(1) + " ث";
      els.placeBtn.disabled = true;
    } else if (els.placeFill.style.width !== "0%") {
      els.placeFill.style.width = "0%";
      els.placeLabel.textContent = "ضع بيكسل";
      updatePlaceEnabled();
    } else {
      els.placeLabel.textContent = selected ? "ضع بيكسل" : "اختر بيكسل";
    }
  }

  function startCooldown(ms) {
    cooldownUntil = Date.now() + ms;
    updatePlaceEnabled();
  }

  let toastTimer = null;
  function toast(text) {
    els.toast.textContent = text;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
  }

  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function popSound() {
    if (muted) return;
    const ac = ensureAudio();
    if (!ac) return;
    const t = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(620, t);
    osc.frequency.exponentialRampToValueAtTime(240, t + 0.09);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    osc.connect(gain).connect(ac.destination);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  function renderPalette() {
    els.palette.innerHTML = "";
    PALETTE.forEach((hex, idx) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swatch";
      b.style.background = hex;
      b.dataset.light = hex === "#FFFFFF" || hex === "#F5E6C8" || hex === "#D1D5DB" || hex === "#FACC15" ? "1" : "0";
      b.setAttribute("role", "option");
      b.setAttribute("aria-label", COLOR_NAMES[idx]);
      b.setAttribute("aria-selected", idx === selectedColor ? "true" : "false");
      b.title = COLOR_NAMES[idx];
      b.addEventListener("click", () => {
        selectedColor = idx;
        [...els.palette.children].forEach((el, i) => el.setAttribute("aria-selected", i === idx ? "true" : "false"));
      });
      els.palette.appendChild(b);
    });
  }

  function renderIdentity() {
    els.identityName.textContent = displayName();
    els.identityCity.textContent = identity.city;
  }

  let draftCity = identity.city;
  function renderCities() {
    els.cityGrid.innerHTML = "";
    CITIES.forEach((city) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "city-opt";
      b.textContent = city;
      b.setAttribute("aria-pressed", city === draftCity ? "true" : "false");
      b.addEventListener("click", () => {
        draftCity = city;
        [...els.cityGrid.children].forEach((el) => el.setAttribute("aria-pressed", el.textContent === city ? "true" : "false"));
      });
      els.cityGrid.appendChild(b);
    });
  }

  function openSheet(which) {
    els.backdrop.hidden = false;
    els.identitySheet.hidden = which !== "identity";
    els.leadSheet.hidden = which !== "lead";
    if (which === "identity") {
      draftCity = identity.city;
      els.nameInput.value = identity.name;
      renderCities();
      setTimeout(() => els.nameInput.focus(), 30);
    }
    if (which === "lead") renderLeaderboard();
  }

  function closeSheets() {
    els.backdrop.hidden = true;
    els.identitySheet.hidden = true;
    els.leadSheet.hidden = true;
  }

  function renderLeaderboard() {
    els.leadOnline.textContent = String(online);
    els.leadTotal.textContent = String(totalPixels);
    const rows = (topCities && topCities.length ? topCities : CITIES.map((city) => ({ city, count: 0 })));
    const max = Math.max(1, ...rows.map((r) => r.count || 0));
    els.leadList.innerHTML = "";
    rows.forEach((row, idx) => {
      const li = document.createElement("li");
      li.className = "lead-row";
      const rank = document.createElement("div");
      rank.className = "lead-rank";
      rank.textContent = String(idx + 1);
      const main = document.createElement("div");
      main.className = "lead-main";
      const name = document.createElement("div");
      name.className = "lead-name";
      const city = document.createElement("span");
      city.textContent = row.city;
      const pct = document.createElement("span");
      pct.textContent = row.city === identity.city ? "مدينتك" : "";
      name.append(city, pct);
      const bar = document.createElement("div");
      bar.className = "bar";
      const fill = document.createElement("i");
      fill.style.width = ((row.count || 0) / max) * 100 + "%";
      bar.appendChild(fill);
      main.append(name, bar);
      const count = document.createElement("div");
      count.className = "lead-count";
      count.textContent = String(row.count || 0);
      li.append(rank, main, count);
      els.leadList.appendChild(li);
    });
  }

  function setOnline(n) {
    online = n;
    els.onlineCount.textContent = String(n);
    if (!els.leadSheet.hidden) renderLeaderboard();
  }

  function applyMetaMap(map) {
    meta.fill(null);
    if (!map) return;
    for (const [k, v] of Object.entries(map)) {
      const i = Number(k);
      if (Number.isInteger(i) && i >= 0 && i < SIZE) meta[i] = v;
    }
  }

  function applySnapshotBinary(buffer) {
    const viewBytes = new DataView(buffer);
    if (buffer.byteLength < 16 + SIZE) return false;
    if (viewBytes.getUint8(0) !== 0x53 || viewBytes.getUint8(1) !== 0x50) return false;
    const w = viewBytes.getUint16(4, true);
    const h = viewBytes.getUint16(6, true);
    if (w !== WIDTH || h !== HEIGHT) return false;
    totalPixels = viewBytes.getUint32(8, true);
    setOnline(viewBytes.getUint16(12, true));
    const cd = viewBytes.getUint16(14, true);
    if (cd >= 0) cooldownMs = cd || cooldownMs;
    colors.set(new Uint8Array(buffer, 16, SIZE));
    repaintAll();
    dirtyDraw = true;
    return true;
  }

  function applyStateJson(data) {
    if (data.colors) {
      const bin = Uint8Array.from(atob(data.colors), (c) => c.charCodeAt(0));
      if (bin.length === SIZE) colors.set(bin);
    }
    if (data.meta) applyMetaMap(data.meta);
    if (typeof data.totalPixels === "number") totalPixels = data.totalPixels;
    if (typeof data.online === "number") setOnline(data.online);
    if (typeof data.cooldownMs === "number") cooldownMs = data.cooldownMs;
    if (Array.isArray(data.topCities)) topCities = data.topCities;
    repaintAll();
    updateInspector();
    if (!els.leadSheet.hidden) renderLeaderboard();
    dirtyDraw = true;
  }

  function applyPixel(msg) {
    const x = msg.x, y = msg.y;
    if (!Number.isInteger(x) || !Number.isInteger(y)) return;
    const i = y * WIDTH + x;
    if (i < 0 || i >= SIZE) return;
    colors[i] = msg.color;
    meta[i] = { user: msg.user, city: msg.city, ts: msg.ts };
    paintPixel(i);
    offCtx.putImageData(image, 0, 0);
    if (typeof msg.totalPixels === "number") totalPixels = msg.totalPixels;
    if (Array.isArray(msg.topCities)) topCities = msg.topCities;
    if (selected && selected.x === x && selected.y === y) updateInspector();
    if (!els.leadSheet.hidden) renderLeaderboard();
    dirtyDraw = true;
  }

  function connect() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(proto + "//" + location.host + "/ws");
    ws.binaryType = "arraybuffer";
    socket = ws;
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "hello", session: identity.session }));
      updatePlaceEnabled();
    });
    ws.addEventListener("message", (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        applySnapshotBinary(ev.data);
        return;
      }
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || !msg.type) return;
      if (msg.type === "meta") {
        applyMetaMap(msg.meta);
        if (typeof msg.totalPixels === "number") totalPixels = msg.totalPixels;
        if (typeof msg.online === "number") setOnline(msg.online);
        if (typeof msg.cooldownMs === "number" && msg.cooldownMs > 0) cooldownMs = msg.cooldownMs;
        if (Array.isArray(msg.topCities)) topCities = msg.topCities;
        updateInspector();
        if (!els.leadSheet.hidden) renderLeaderboard();
      } else if (msg.type === "pixel") {
        applyPixel(msg);
      } else if (msg.type === "online") {
        setOnline(msg.count || 0);
      } else if (msg.type === "placed") {
        startCooldown(msg.cooldownMs || cooldownMs);
        popSound();
        noteOwnPlacement();
      } else if (msg.type === "cooldown") {
        startCooldown(msg.remainingMs || cooldownMs);
        toast("مهلة قصيرة قبل البيكسل الجاي");
      } else if (msg.type === "error") {
        toast("تعذر وضع البيكسل");
      } else if (msg.type === "reset") {
        toast("تمت إعادة اللوحة");
        setSelected(null);
      }
    });
    ws.addEventListener("close", () => {
      if (socket === ws) socket = null;
      updatePlaceEnabled();
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 1200);
    });
    ws.addEventListener("error", () => {
      try { ws.close(); } catch (_) {}
    });
  }

  function placeSelected() {
    if (!selected) {
      toast("اختر بيكسل من اللوحة أول");
      return;
    }
    if (!identity.seen) {
      openSheet("identity");
      return;
    }
    if (!socket || socket.readyState !== 1) {
      toast("الاتصال انقطع، نحاول نرجع...");
      return;
    }
    if (Date.now() < cooldownUntil) return;
    socket.send(JSON.stringify({
      type: "place",
      x: selected.x,
      y: selected.y,
      color: selectedColor,
      user: displayName(),
      city: identity.city,
      session: identity.session,
    }));
  }

  async function shareBoard() {
    const scale = 8;
    const headerH = 150;
    const footerH = 78;
    const pad = 48;
    const out = document.createElement("canvas");
    out.width = WIDTH * scale + pad * 2;
    out.height = HEIGHT * scale + headerH + footerH;
    const c = out.getContext("2d");
    c.fillStyle = "#090d16";
    c.fillRect(0, 0, out.width, out.height);
    const glow = c.createRadialGradient(out.width / 2, 40, 20, out.width / 2, 80, 520);
    glow.addColorStop(0, "rgba(22,163,74,0.28)");
    glow.addColorStop(1, "rgba(9,13,22,0)");
    c.fillStyle = glow;
    c.fillRect(0, 0, out.width, headerH + 40);

    c.direction = "rtl";
    c.fillStyle = "#f8fafc";
    c.font = "700 54px 'IBM Plex Sans Arabic', 'Noto Sans Arabic', sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("لوحة بيكسل السعودية", out.width / 2, 68);
    c.fillStyle = "#86efac";
    c.font = "500 26px 'IBM Plex Sans Arabic', 'Noto Sans Arabic', sans-serif";
    c.fillText("ارسموا مع بعض لايف", out.width / 2, 116);

    c.imageSmoothingEnabled = false;
    c.fillStyle = "#0b1220";
    c.fillRect(pad - 10, headerH - 10, WIDTH * scale + 20, HEIGHT * scale + 20);
    c.drawImage(off, 0, 0, WIDTH, HEIGHT, pad, headerH, WIDTH * scale, HEIGHT * scale);

    const footerTop = out.height - footerH;
    const barGrad = c.createLinearGradient(0, footerTop, out.width, out.height);
    barGrad.addColorStop(0, "#1d4ed8");
    barGrad.addColorStop(0.55, "#2563eb");
    barGrad.addColorStop(1, "#38bdf8");
    c.fillStyle = barGrad;
    c.fillRect(0, footerTop, out.width, footerH);
    c.fillStyle = "#ffffff";
    c.font = "700 28px 'IBM Plex Sans Arabic', 'Noto Sans Arabic', sans-serif";
    c.direction = "rtl";
    c.textAlign = "center";
    c.fillText("برعاية Ruckus • مسابقات وفعاليات يومية • ruckusar.site", out.width / 2, footerTop + footerH / 2);

    const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
    if (blob) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "saudi-pixel-board.png";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    }

    const text = "ارسم معنا لايف في لوحة بيكسل السعودية 🎨🇸🇦 أنا أفزع لـ " + identity.city + "! وفيه مسابقات وجوائز يومية في Ruckus 🏆";
    const shareUrl = "https://twitter.com/intent/tweet?text=" + encodeURIComponent(text + "\n" + location.origin + "\nhttps://ruckusar.site");
    window.open(shareUrl, "_blank", "noopener,noreferrer");
  }

  // Pointer gestures
  const pointers = new Map();
  let gesture = null;

  function pointerList() {
    return [...pointers.values()];
  }

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      gesture = {
        kind: "pan",
        moved: false,
        startX: e.clientX,
        startY: e.clientY,
        origX: view.x,
        origY: view.y,
        id: e.pointerId,
      };
    } else if (pointers.size === 2) {
      const [a, b] = pointerList();
      gesture = {
        kind: "pinch",
        moved: true,
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        scale: view.scale,
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
        wx: ((a.x + b.x) / 2 - view.x) / view.scale,
        wy: ((a.y + b.y) / 2 - view.y) / view.scale,
      };
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === "mouse") {
        hover = screenToPixel(e.clientX, e.clientY);
        dirtyDraw = true;
      }
      return;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gesture) return;

    if (gesture.kind === "pinch" && pointers.size >= 2) {
      const [a, b] = pointerList();
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const next = Math.min(view.max, Math.max(view.min, gesture.scale * (dist / gesture.dist)));
      view.scale = next;
      view.x = cx - gesture.wx * next;
      view.y = cy - gesture.wy * next;
      clampView();
      dirtyDraw = true;
      return;
    }

    if (gesture.kind === "pan" && pointers.size === 1) {
      const dx = e.clientX - gesture.startX;
      const dy = e.clientY - gesture.startY;
      if (!gesture.moved && Math.hypot(dx, dy) > 7) {
        gesture.moved = true;
        canvas.classList.add("dragging");
      }
      if (gesture.moved) {
        view.x = gesture.origX + dx;
        view.y = gesture.origY + dy;
        clampView();
        dirtyDraw = true;
      }
    }
  });

  function endPointer(e) {
    const was = gesture;
    pointers.delete(e.pointerId);
    canvas.classList.remove("dragging");
    if (was && was.kind === "pan" && !was.moved && pointers.size === 0) {
      const pixel = screenToPixel(e.clientX, e.clientY);
      if (pixel) setSelected(pixel);
    }
    if (pointers.size === 1) {
      const p = pointerList()[0];
      gesture = {
        kind: "pan",
        moved: true,
        startX: p.x,
        startY: p.y,
        origX: view.x,
        origY: view.y,
      };
    } else if (pointers.size === 0) {
      gesture = null;
    }
  }
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") {
      hover = null;
      dirtyDraw = true;
    }
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0015);
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  document.getElementById("zoomIn").addEventListener("click", () => {
    zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1.25);
  });
  document.getElementById("zoomOut").addEventListener("click", () => {
    zoomAt(window.innerWidth / 2, window.innerHeight / 2, 0.8);
  });
  document.getElementById("zoomFit").addEventListener("click", () => fitBoard());

  els.placeBtn.addEventListener("click", placeSelected);
  document.getElementById("shareBtn").addEventListener("click", () => {
    shareBoard().catch(() => toast("تعذر تجهيز الصورة"));
  });
  document.getElementById("leadBtn").addEventListener("click", () => openSheet("lead"));
  document.getElementById("closeLead").addEventListener("click", closeSheets);
  els.identityBtn.addEventListener("click", () => openSheet("identity"));
  els.backdrop.addEventListener("click", closeSheets);

  document.getElementById("saveIdentity").addEventListener("click", () => {
    const name = els.nameInput.value.replace(/[<>&"'\\\u0000-\u001F]/g, "").replace(/\s+/g, " ").trim().slice(0, 20);
    identity.name = name;
    identity.city = CITIES.includes(draftCity) ? draftCity : "الرياض";
    identity.seen = true;
    localStorage.setItem("spb_name", identity.name);
    localStorage.setItem("spb_city", identity.city);
    localStorage.setItem("spb_seen", "1");
    renderIdentity();
    closeSheets();
    if (!els.leadSheet.hidden) renderLeaderboard();
  });

  function renderMute() {
    els.muteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    els.muteBtn.title = muted ? "تشغيل الصوت" : "كتم الصوت";
    els.muteBtn.style.opacity = muted ? "0.55" : "1";
  }
  els.muteBtn.addEventListener("click", () => {
    muted = !muted;
    localStorage.setItem("spb_muted", muted ? "1" : "0");
    renderMute();
  });


  const RUCKUS_MESSAGES = [
    "مسابقات يومية وجوائز في Ruckus — شارك الآن ←",
    "تحديات وفعاليات كل أسبوع ومجتمع عربي كامل في Ruckus ←",
    "عاجبتك الفزعة؟ مسابقات وجوائز أقوى تنتظرك داخل Ruckus ←",
    "شات، ألعاب، ومسابقات يومية بدون قيود في Ruckus ←",
  ];
  let ruckusIndex = 0;
  const ruckusMsg = document.getElementById("ruckusMsg");
  setInterval(() => {
    if (!ruckusMsg) return;
    ruckusMsg.classList.add("swap");
    setTimeout(() => {
      ruckusIndex = (ruckusIndex + 1) % RUCKUS_MESSAGES.length;
      ruckusMsg.textContent = RUCKUS_MESSAGES[ruckusIndex];
      ruckusMsg.classList.remove("swap");
    }, 250);
  }, 6000);

  const promoModal = document.getElementById("promoModal");
  function hidePromo() {
    if (promoModal) promoModal.hidden = true;
  }
  function maybeShowPromo() {
    if (!promoModal) return;
    if (sessionStorage.getItem("spb_ruckus_promo") === "1") return;
    sessionStorage.setItem("spb_ruckus_promo", "1");
    promoModal.hidden = false;
  }
  function noteOwnPlacement() {
    const n = Number(sessionStorage.getItem("spb_own_pixels") || "0") + 1;
    sessionStorage.setItem("spb_own_pixels", String(n));
    if (n >= 3) maybeShowPromo();
  }
  document.getElementById("promoClose").addEventListener("click", hidePromo);
  document.getElementById("promoLater").addEventListener("click", hidePromo);
  promoModal.addEventListener("click", (e) => {
    if (e.target === promoModal) hidePromo();
  });

  window.addEventListener("resize", resize);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSheets();
  });

  renderPalette();
  renderIdentity();
  renderMute();
  repaintAll();
  resize();
  requestAnimationFrame(loop);

  fetch("/api/state", { cache: "no-store" })
    .then((r) => r.json())
    .then((data) => applyStateJson(data))
    .catch(() => {});

  connect();

  if (!identity.seen) {
    setTimeout(() => openSheet("identity"), 450);
  }

  window.__spb = {
    select(x, y) { setSelected({ x, y }); },
    place: placeSelected,
    state() {
      return { selected, selectedColor, online, totalPixels, scale: view.scale };
    },
  };
})();
