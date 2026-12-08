// BHEESHMA MIND AI worker v3 (UPSTOX)
// सीक्रेट के नाम: UPSTOX_TOKEN (Analytics Token), GEMINI_KEY
// वही रास्ते: /quotes, /history, POST (Gemini), /login, /auth (पुराने ऐप से मेल के लिए)
// नए रास्ते: /diag (जाँच), /search (इंस्ट्रुमेंट खोज)
// जवाब का ढाँचा वही रखा गया है जो वेबसाइट पहले से पढ़ती है (d[].n/v.lp/chp..., candles[[ts,o,h,l,c,v]]).
const UP = "https://api.upstox.com";
const REDIRECT = "https://rahul20096469.github.io/bheeshma-mind-ai";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type,X-Fy-Token",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Expose-Headers": "X-Cache,Retry-After",
  "Access-Control-Max-Age": "86400"
};
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json", ...h } });
const clean = s => String(s || "").toUpperCase().replace(/[^A-Z0-9&-]/g, "");
const ymd = d => d.toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// वेबसाइट के नाम (Fyers-शैली) जो d[].n में लौटाने हैं
const SITE_NAME = {
  NIFTY50: "NSE:NIFTY50-INDEX",
  BANKNIFTY: "NSE:NIFTYBANK-INDEX"
};
const siteName = sym => SITE_NAME[sym] || "NSE:" + sym + "-EQ";
// इंडेक्स: पहले इंस्ट्रुमेंट-खोज से, न मिले तो यह अनुमानित key (असत्यापित)
const IDX = {
  NIFTY50: { q: "Nifty 50", hint: "NSE_INDEX|Nifty 50" },
  BANKNIFTY: { q: "Nifty Bank", hint: "NSE_INDEX|Nifty Bank" }
};

const MEM = new Map(), TTL_Q = 5000, TTL_H = 6 * 3600e3, TTL_R = 24 * 3600e3;
function prune() { if (MEM.size > 400) { const n = Date.now(); for (const [k, v] of MEM) if (v.exp < n) MEM.delete(k); if (MEM.size > 400) MEM.clear(); } }

// ---- Upstox माँग: जवाब को साफ़ ढाँचे में बदलना ----
async function upstream(path, env) {
  if (!env.UPSTOX_TOKEN) {
    return { status: 401, retryAfter: null, ok: false, body: { s: "error", code: -8, message: "वर्कर में UPSTOX_TOKEN सीक्रेट नहीं मिला (token)" } };
  }
  const r = await fetch(UP + path, { headers: { Authorization: "Bearer " + env.UPSTOX_TOKEN, Accept: "application/json" } });
  const t = await r.text(), ra = r.headers.get("retry-after") || null;
  let j = null; try { j = JSON.parse(t); } catch (e) { }
  if (j === null) {
    const c = /1015/.test(t);
    return { status: r.status === 200 ? 502 : r.status, retryAfter: ra, ok: false, body: { s: "error", code: r.status, upstream: "non-json", cf1015: c, message: c ? "Cloudflare Error 1015: IP-आधारित rate-limit" : "अपस्टॉक ने JSON नहीं दिया (HTTP " + r.status + ")" } };
  }
  const bad = !r.ok || j.status === "error";
  if (!bad) return { status: 200, retryAfter: ra, ok: true, body: j };
  const e0 = Array.isArray(j.errors) && j.errors[0] ? j.errors[0] : {};
  let msg = String(e0.message || j.message || "HTTP " + r.status), code = r.status;
  if (r.status === 401) { code = -8; msg = "टोकन गलत/खत्म (UPSTOX_TOKEN) — " + msg; }
  else if (r.status === 403) { msg = "अनुमति/IP समस्या — " + msg; }
  else if (r.status === 429) { msg = "Too many requests — rate limit (429) — " + msg; }
  return { status: r.status, retryAfter: ra, ok: false, body: { s: "error", code, errorCode: e0.errorCode || e0.error_code || null, message: msg } };
}
async function cached(key, ttl, path, env) {
  prune(); const now = Date.now(), c = MEM.get(key);
  if (c && c.exp > now) return { res: await c.p, hit: true };
  const p = upstream(path, env); MEM.set(key, { exp: now + ttl, p }); let res;
  try { res = await p; } catch (e) { MEM.delete(key); throw e; }
  if (!res.ok) MEM.delete(key);
  return { res, hit: false };
}
const outErr = (x, hit) => J(x.body, x.status, { "X-Cache": hit ? "HIT" : "MISS", ...(x.retryAfter ? { "Retry-After": x.retryAfter } : {}) });

// ---- सिंबल → Upstox instrument_key ----
const rows = j => Array.isArray(j && j.data) ? j.data : (Array.isArray(j && j.records) ? j.records : []);
const rSym = x => clean(x.trading_symbol || x.tradingsymbol || x.symbol || x.short_name || "");
const rKey = x => x.instrument_key || (x.segment && x.isin ? x.segment + "|" + x.isin : "");
async function resolve(sym, env) {
  const ck = "r|" + sym, now = Date.now(), c = MEM.get(ck);
  if (c && c.exp > now) return c.v;
  let v = null;
  if (IDX[sym]) {
    try {
      const { res } = await cached("s|" + ck, TTL_R, "/v2/instruments/search?query=" + encodeURIComponent(IDX[sym].q) + "&exchanges=NSE&segments=INDEX&records=10", env);
      if (res.ok) {
        const want = IDX[sym].q.toUpperCase().replace(/\s+/g, "");
        const m = rows(res.body).find(x => String(x.name || x.trading_symbol || x.short_name || "").toUpperCase().replace(/\s+/g, "") === want);
        if (m && rKey(m)) v = { key: rKey(m), via: "search" };
      }
    } catch (e) { }
    if (!v) v = { key: IDX[sym].hint, via: "hint" };
  } else {
    const { res } = await cached("s|" + ck, TTL_R, "/v2/instruments/search?query=" + encodeURIComponent(sym) + "&exchanges=NSE&segments=EQ&records=10", env);
    if (!res.ok) { const e = new Error(res.body.message); e.up = res; throw e; }
    const m = rows(res.body).find(x => rSym(x) === sym && rKey(x));
    if (m) v = { key: rKey(m), via: "search" };
  }
  MEM.set(ck, { exp: now + (v ? TTL_R : 300e3), v });
  return v;
}

// ---- /quotes ----
async function quotes(env, symbols) {
  const syms = [...new Set(symbols.map(clean).filter(Boolean))].slice(0, 50);
  const keyOf = {}, d = [];
  let firstErr = null;
  for (const s of syms) {
    try { const r = await resolve(s, env); if (r) keyOf[s] = r.key; else d.push({ n: siteName(s), s: "error", errmsg: "इंस्ट्रुमेंट नहीं मिला", v: null }); }
    catch (e) { if (e.up && !firstErr) firstErr = e.up; d.push({ n: siteName(s), s: "error", errmsg: String(e.message || e).slice(0, 120), v: null }); }
  }
  const keys = Object.values(keyOf);
  if (!keys.length) {
    if (firstErr) return { res: firstErr, hit: false };
    return { res: { status: 200, ok: true, body: { s: "ok", d } }, hit: false };
  }
  const path = "/v3/market-quote/quotes?instrument_key=" + keys.map(encodeURIComponent).join(",");
  const { res, hit } = await cached("q|" + keys.slice().sort().join(","), TTL_Q, path, env);
  if (!res.ok) return { res, hit };
  const data = (res.body && res.body.data) || {}, byTok = {};
  for (const [k, q] of Object.entries(data)) { if (!q) continue; byTok[q.instrument_token || k.replace(":", "|")] = q; byTok[k] = q; }
  for (const s of Object.keys(keyOf)) {
    const key = keyOf[s], q = byTok[key] || byTok[key.replace("|", ":")];
    if (!q || q.last_price == null) { d.push({ n: siteName(s), s: "error", errmsg: "भाव नहीं मिला", v: null }); continue; }
    const lp = +q.last_price, nc = q.net_change, o = q.ohlc || {};
    if (nc == null || !isFinite(+nc) || !(lp - +nc)) { d.push({ n: siteName(s), s: "error", errmsg: "net_change नहीं मिला", v: null }); continue; }
    const prev = lp - +nc, ts = q.timestamp ? Math.floor(Date.parse(q.timestamp) / 1000) : 0;
    d.push({ n: siteName(s), s: "ok", v: { lp, chp: +nc / prev * 100, ch: +nc, volume: q.volume == null ? 0 : +q.volume, open_price: +o.open, high_price: +o.high, low_price: +o.low, prev_close_price: prev, tt: isFinite(ts) ? ts : 0 } });
  }
  return { res: { status: 200, ok: true, body: { s: "ok", d } }, hit };
}

// ---- /history ----
async function history(env, symRaw) {
  const sym = clean(symRaw);
  const r = await resolve(sym, env);
  if (!r) return { res: { status: 200, ok: false, body: { s: "error", code: 404, message: "इंस्ट्रुमेंट नहीं मिला: " + sym } }, hit: false };
  const to = new Date(Date.now() - 864e5), from = new Date(Date.now() - 360 * 864e5);
  const path = "/v3/historical-candle/" + encodeURIComponent(r.key) + "/days/1/" + ymd(to) + "/" + ymd(from);
  const { res, hit } = await cached("h|" + r.key + "|" + ymd(to), TTL_H, path, env);
  if (!res.ok) return { res, hit };
  const cs = ((res.body && res.body.data && res.body.data.candles) || []).map(c => {
    const t = typeof c[0] === "number" ? (c[0] > 1e11 ? Math.floor(c[0] / 1000) : c[0]) : Math.floor(Date.parse(c[0]) / 1000);
    return [t, +c[1], +c[2], +c[3], +c[4], +(c[5] || 0)];
  }).filter(c => isFinite(c[0]) && c.slice(1, 5).every(isFinite)).sort((a, b) => a[0] - b[0]);
  return { res: { status: 200, ok: true, body: { s: "ok", candles: cs } }, hit };
}

// ---- Gemini (पहले जैसा) ----
async function gemini(env, prompt) {
  for (const m of ["gemini-flash-lite-latest", "gemini-flash-latest"]) for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
    const j = await r.json(); const t = j?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (t) return t;
    if (![429, 500, 503].includes(r.status)) return JSON.stringify(j);
    await sleep(800 * (i + 1));
  }
  return "Gemini अभी व्यस्त है, थोड़ी देर बाद कोशिश करें।";
}

// ---- /diag : असली जाँच (टोकन कभी नहीं दिखता) ----
async function diag(env) {
  const o = { worker: "v3-upstox", has_token: !!env.UPSTOX_TOKEN, tests: {} };
  const T = async (name, fn) => { const t0 = Date.now(); try { o.tests[name] = { ok: true, ms: Date.now() - t0, ...(await fn()) }; } catch (e) { o.tests[name] = { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 160) }; } };
  await T("resolve_RELIANCE", async () => { const r = await resolve("RELIANCE", env); return { found: !!r, key: r && r.key }; });
  await T("resolve_NIFTY50", async () => { const r = await resolve("NIFTY50", env); return { found: !!r, key: r.key, via: r.via }; });
  await T("quotes", async () => {
    const { res } = await quotes(env, ["RELIANCE", "NIFTY50"]);
    if (!res.ok) return { ok: false, http: res.status, message: res.body.message };
    return { items: res.body.d.map(x => ({ n: x.n, s: x.s, lp: x.v && x.v.lp, errmsg: x.errmsg })) };
  });
  await T("history_RELIANCE", async () => {
    const { res } = await history(env, "RELIANCE");
    if (!res.ok) return { ok: false, http: res.status, message: res.body.message };
    const c = res.body.candles; return { candles: c.length, first: c[0] && new Date(c[0][0] * 1000).toISOString(), last: c.length && new Date(c[c.length - 1][0] * 1000).toISOString() };
  });
  return o;
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url), p = u.pathname;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      if (p === "/login") return Response.redirect(REDIRECT + "?auth_code=upstox-server", 302);
      if (p === "/auth" && req.method === "POST") return J({ token: "SERVER" });
      if (p === "/quotes") {
        const { res, hit } = await quotes(env, (u.searchParams.get("symbols") || "").split(","));
        return res.ok ? J(res.body, 200, { "X-Cache": hit ? "HIT" : "MISS" }) : outErr(res, hit);
      }
      if (p === "/history") {
        const { res, hit } = await history(env, u.searchParams.get("symbol") || "");
        return res.ok ? J(res.body, 200, { "X-Cache": hit ? "HIT" : "MISS" }) : outErr(res, hit);
      }
      if (p === "/diag") return J(await diag(env));
      if (p === "/search") {
        const q = (u.searchParams.get("q") || "").slice(0, 60); if (!q) return J({ s: "error", message: "q दीजिए" }, 400);
        const ex = (u.searchParams.get("exchanges") || "ALL").replace(/[^A-Z,]/gi, ""), sg = (u.searchParams.get("segments") || "ALL").replace(/[^A-Z_,]/gi, "");
        const { res, hit } = await cached("s|" + q + ex + sg, TTL_R, "/v2/instruments/search?query=" + encodeURIComponent(q) + "&exchanges=" + ex + "&segments=" + sg + "&records=15", env);
        if (!res.ok) return outErr(res, hit);
        return J({ s: "ok", items: rows(res.body).map(x => ({ instrument_key: rKey(x), trading_symbol: x.trading_symbol || x.symbol || null, name: x.name || x.short_name || null, segment: x.segment || null, exchange: x.exchange || null, expiry: x.expiry || null })) });
      }
      if (req.method === "POST") { const { prompt } = await req.json(); return J({ text: await gemini(env, String(prompt || "").slice(0, 6000)) }); }
      return new Response("BHEESHMA worker v3 (Upstox) chal raha hai", { headers: CORS });
    } catch (e) { return J({ s: "error", error: String(e && e.message || e) }, 500); }
  }
};
