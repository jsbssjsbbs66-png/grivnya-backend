/** Кімнати для гри вдвох: віддає саму гру за посиланням і передає накази від одного до другого. Нічого не зберігає. */
import { createHash, randomBytes, randomInt } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "game");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".mp3": "audio/mpeg" };
const ABC = "abcdefghjkmnpqrstuvwxyz23456789";
const MAX_ROOMS = 400;
const LIFE = 30 * 60e3;
/** Безкоштовний трафік обмежений: гру качають лише гості живих кімнат, і не більше цих меж */
const PER_ROOM = 260e6;
const PER_RUN = 1200e6;
let spent = 0;
/** Власне посилання господаря: гра в браузері без кімнати. Тут лише відбиток ключа, сам ключ ніде не лежить. */
const OWNER = "541ffbef9ae79a3d195398f401904629262f2b4237b164e2c3aa07c793754f69";
const owner = (k) => Boolean(k) && hash(k) === OWNER;
const OPEN = new Set(["/og.jpg", "/favicon.svg", "/robots.txt", "/.well-known/assetlinks.json"]);
const page = (res, code, t) => res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Князівство</title><body style="margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;font:20px Georgia,serif;background:#1a130b;color:#ffe9b4;padding:24px"><h1>Князівство</h1><p>${t}</p></body></html>`);
/** Код → два місця. Місце тримає ключ, тож зі зв'язку можна випасти й вернутись. */
const rooms = new Map();
const name = () => Array.from({ length: 5 }, () => ABC[randomInt(ABC.length)]).join("");
const hash = (s) => createHash("sha256").update(String(s)).digest("hex");

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let p;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    return res.writeHead(400).end();
  }
  if (p === "/health") return res.writeHead(200, { "access-control-allow-origin": "*" }).end("ok");
  if (p.startsWith("/play/")) {
    const k = p.slice(6).replace(/\/$/, "");
    if (!owner(k)) return page(res, 404, "Такого посилання нема.");
    const sec = req.headers["x-forwarded-proto"]?.startsWith("https") ? "; Secure" : "";
    return res.writeHead(302, { location: "/", "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": `play=${k}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${sec}` }).end();
  }
  if (p.startsWith("/r/")) {
    const code = p.slice(3).replace(/\/$/, "").toLowerCase();
    if (!rooms.has(code)) return page(res, 404, "Це посилання вже не діє.<br>Попроси друга надіслати нове.");
    if (spent > PER_RUN) return page(res, 503, "Сьогодні забагато гостей.<br>Спробуй пізніше.");
    // Запрошення: та сама сторінка, але файли від кореня й картка для Telegram
    const host = `https://${String(req.headers.host ?? "").replace(/[^a-z0-9.:-]/gi, "")}`;
    const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/<meta property="og:[^>]*>\s*/g, "").replace("<head>", `<head><base href="/"><meta property="og:title" content="Гайда грати в «Князівство»!"><meta property="og:description" content="Друг кличе тебе в партію. Відкрий і тисни «Грати»."><meta property="og:image" content="${host}/og.jpg">`);
    return res.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": `room=${code}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${req.headers["x-forwarded-proto"]?.startsWith("https") ? "; Secure" : ""}` }).end(html);
  }
  const room = rooms.get(/(?:^|;\s*)room=([a-z0-9]{5,7})/.exec(req.headers.cookie ?? "")?.[1]);
  const mine = owner(/(?:^|;\s*)play=([A-Za-z0-9]{8,20})/.exec(req.headers.cookie ?? "")?.[1]);
  if (!OPEN.has(p) && (spent > PER_RUN || (!mine && (!room || room.bytes > PER_ROOM)))) return p === "/" || p === "/index.html" ? page(res, 200, "Щоб грати вдвох, відкрий посилання від друга.") : res.writeHead(403).end();
  if (p === "/") p = "/index.html";
  const f = path.normalize(path.join(ROOT, p));
  if (!f.startsWith(ROOT + path.sep)) return res.writeHead(403).end();
  fs.stat(f, (err, st) => {
    if (err || !st.isFile()) return res.writeHead(404).end();
    const gz = fs.existsSync(`${f}.gz`) && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "");
    const head = { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream", "cache-control": p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
    if (gz) head["content-encoding"] = "gzip";
    head["content-length"] = gz ? fs.statSync(`${f}.gz`).size : st.size;
    res.writeHead(200, head);
    if (req.method !== "HEAD") {
      spent += head["content-length"];
      if (room) room.bytes += head["content-length"];
    }
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(gz ? `${f}.gz` : f).on("error", () => res.destroy()).pipe(res);
  });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
server.on("upgrade", (req, sock, head) => {
  if (new URL(req.url, "http://x").pathname !== "/ws") return sock.destroy();
  wss.handleUpgrade(req, sock, head, (ws) => wss.emit("connection", ws, req));
});
const say = (ws, m) => ws?.readyState === 1 && ws.send(JSON.stringify(m));
wss.on("connection", (ws, req) => {
  const q = new URL(req.url, "http://x").searchParams;
  const key = String(q.get("key") ?? "").slice(0, 80);
  let code = String(q.get("room") ?? "").toLowerCase();
  const no = (why) => {
    say(ws, { e: "no", why });
    ws.close();
  };
  if (key.length < 16) return no("bad");
  if (!code) {
    if (rooms.size >= MAX_ROOMS) return no("busy");
    do code = name(); while (rooms.has(code));
    rooms.set(code, { seats: [{ key: hash(key), ws: null }, null], at: Date.now(), bytes: 0 });
  }
  const room = rooms.get(code);
  if (!room) return no("gone");
  let i = room.seats.findIndex((s) => s?.key === hash(key));
  if (i < 0) {
    if (room.seats[1]) return no("full");
    room.seats[1] = { key: hash(key), ws: null };
    i = 1;
  }
  const seat = room.seats[i];
  seat.ws?.close();
  seat.ws = ws;
  room.at = Date.now();
  const other = () => room.seats[1 - i]?.ws;
  say(ws, { e: "in", room: code, seat: i });
  if (other()?.readyState === 1) {
    say(ws, { e: "here" });
    say(other(), { e: "here" });
  }
  let budget = 400;
  const refill = setInterval(() => (budget = Math.min(400, budget + 120)), 1000);
  ws.alive = true;
  ws.on("pong", () => (ws.alive = true));
  ws.on("message", (data, bin) => {
    if (bin) return;
    if ((budget -= 1) < 0) return ws.close(1008, "rate");
    room.at = Date.now();
    const o = other();
    if (o?.readyState === 1 && o.bufferedAmount < 8e6) o.send(data.toString());
  });
  ws.on("error", () => {});
  ws.on("close", () => {
    clearInterval(refill);
    if (seat.ws !== ws) return;
    seat.ws = null;
    say(other(), { e: "away" });
  });
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) ws.terminate();
    else {
      ws.alive = false;
      ws.ping();
    }
  }
  for (const [c, r] of rooms) if (Date.now() - r.at > LIFE) {
    for (const s of r.seats) s?.ws?.close();
    rooms.delete(c);
  }
}, 20e3);
// Поки хтось чекає друга, безкоштовний сервер не має заснути
setInterval(() => {
  if (process.env.RENDER_EXTERNAL_URL && wss.clients.size) fetch(`${process.env.RENDER_EXTERNAL_URL}/health`).catch(() => {});
}, 5 * 60e3).unref();
server.listen(process.env.PORT ?? 8787, () => console.log("готово", server.address().port));

/** Після запуску сервер сам грає сам із собою через свою публічну адресу: у журналі видно, чи справді працюють посилання */
function selfTest(base) {
  const t0 = Date.now();
  const got = [];
  const open = (q, on) => {
    const w = new WebSocket(`${base.replace(/^http/, "ws")}/ws?key=${q}`);
    all.push(w);
    w.on("message", (d) => on(JSON.parse(d.toString()), w));
    w.on("error", (e) => done(`помилка: ${e.message}`));
    return w;
  };
  const all = [];
  let over = false;
  const done = (why) => {
    if (over) return;
    over = true;
    clearTimeout(stop);
    console.log(`самоперевірка: ${why}; ${got.join(", ")}; ${Date.now() - t0} мс`);
    for (const w of all) w.terminate();
  };
  const stop = setTimeout(() => done("час вийшов"), 20e3);
  const a = randomBytes(16).toString("hex"), b = randomBytes(16).toString("hex");
  let back = false, sent = 0;
  const host = (room) => (d, w) => {
    if (d.e === "in" && !room) {
      room = d.room;
      got.push("кімната є");
      fetch(`${base}/r/${room}`).then(async (r) => got.push(`сторінка гри ${r.status} ${(await r.text()).includes("Князівство")}`)).catch(() => got.push("сторінка гри НІ")).then(() => open(`${b}&room=${room}`, (m, g) => m.n && g.send(JSON.stringify({ a: m.n }))));
    } else if (d.e === "here") {
      got.push(back ? "повернувся після обриву" : "друг зайшов");
      sent = Date.now();
      w.send('{"n":1}');
    } else if (d.a) {
      got.push(`наказ туди й назад ${Date.now() - sent} мс`);
      if (back) return open(`${randomBytes(16).toString("hex")}&room=${room}`, (m) => m.why && (got.push(`третій: ${m.why}`), done("УСЕ ПРАЦЮЄ")));
      back = true;
      w.close();
      setTimeout(() => open(`${a}&room=${room}`, host(room)), 300);
    }
  };
  open(a, host(""));
}
if (process.env.RENDER_EXTERNAL_URL) setTimeout(() => selfTest(process.env.RENDER_EXTERNAL_URL), 60e3).unref();
