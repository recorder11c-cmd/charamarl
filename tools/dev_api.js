#!/usr/bin/env node
// 手元で /api も動かすための試験用サーバー。
//   node tools/dev_api.js [ポート=3004]
// ・データはメモリの中だけ（止めると消える）。本番のデータベースには一切つながない。
// ・管理キーは、起動のたびに乱数で作る。DEV_KEY_FILE を指定すると、そのファイルに書く。
// ・画面のファイルは、このリポジトリをそのまま配る。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.argv[2]) || 3004;

process.env.KV_REST_API_URL = 'http://kv.invalid/';
process.env.KV_REST_API_TOKEN = 'dev';
process.env.APPLY_KEY = crypto.randomBytes(18).toString('hex');
if (process.env.DEV_KEY_FILE) fs.writeFileSync(process.env.DEV_KEY_FILE, process.env.APPLY_KEY, { mode: 0o600 });

// ---------------- メモリの中の Redis（使っている命令だけ） ----------------
const store = new Map(); // key -> { v, exp }
function ent(k) {
  const e = store.get(k);
  if (!e) return null;
  if (e.exp && e.exp <= Date.now()) { store.delete(k); return null; }
  return e;
}
function make(k, init) { let e = ent(k); if (!e) { e = { v: init(), exp: 0 }; store.set(k, e); } return e; }
const glob = p => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
function run(cmd) {
  const [op, ...a] = cmd.map(String);
  const k = a[0];
  switch (op.toUpperCase()) {
    case 'GET': { const e = ent(k); return e && typeof e.v === 'string' ? e.v : null; }
    case 'SET': {
      const e = { v: a[1], exp: 0 };
      for (let i = 2; i < a.length; i++) {
        if (a[i].toUpperCase() === 'EX') e.exp = Date.now() + Number(a[i + 1]) * 1000;
        if (a[i].toUpperCase() === 'NX' && ent(k)) return null;
      }
      store.set(k, e); return 'OK';
    }
    case 'DEL': { let n = 0; a.forEach(x => { if (ent(x)) { store.delete(x); n++; } }); return n; }
    case 'EXISTS': return a.filter(x => ent(x)).length;
    case 'INCR': case 'DECR': case 'INCRBY': {
      const e = make(k, () => '0');
      e.v = String(Number(e.v) + (op.toUpperCase() === 'DECR' ? -1 : op.toUpperCase() === 'INCRBY' ? Number(a[1]) : 1));
      return Number(e.v);
    }
    case 'EXPIRE': { const e = ent(k); if (!e) return 0; e.exp = Date.now() + Number(a[1]) * 1000; return 1; }
    case 'TTL': { const e = ent(k); return !e ? -2 : !e.exp ? -1 : Math.ceil((e.exp - Date.now()) / 1000); }
    case 'MGET': return a.map(x => { const e = ent(x); return e && typeof e.v === 'string' ? e.v : null; });
    case 'HSET': { const e = make(k, () => new Map()); let n = 0; for (let i = 1; i + 1 < a.length; i += 2) { if (!e.v.has(a[i])) n++; e.v.set(a[i], a[i + 1]); } return n; }
    case 'HGET': { const e = ent(k); return e && e.v instanceof Map && e.v.has(a[1]) ? e.v.get(a[1]) : null; }
    case 'HMGET': { const e = ent(k); return a.slice(1).map(f => (e && e.v instanceof Map && e.v.has(f)) ? e.v.get(f) : null); }
    case 'HGETALL': { const e = ent(k); const out = []; if (e && e.v instanceof Map) e.v.forEach((v, f) => out.push(f, v)); return out; }
    case 'HDEL': { const e = ent(k); let n = 0; if (e && e.v instanceof Map) a.slice(1).forEach(f => { if (e.v.delete(f)) n++; }); return n; }
    case 'HINCRBY': { const e = make(k, () => new Map()); const v = Number(e.v.get(a[1]) || 0) + Number(a[2]); e.v.set(a[1], String(v)); return v; }
    case 'SADD': { const e = make(k, () => new Set()); let n = 0; a.slice(1).forEach(m => { if (!e.v.has(m)) { e.v.add(m); n++; } }); return n; }
    case 'SREM': { const e = ent(k); let n = 0; if (e && e.v instanceof Set) a.slice(1).forEach(m => { if (e.v.delete(m)) n++; }); return n; }
    case 'SMEMBERS': { const e = ent(k); return e && e.v instanceof Set ? [...e.v] : []; }
    case 'SISMEMBER': { const e = ent(k); return e && e.v instanceof Set && e.v.has(a[1]) ? 1 : 0; }
    case 'LPUSH': { const e = make(k, () => []); a.slice(1).forEach(m => e.v.unshift(m)); return e.v.length; }
    case 'RPUSH': { const e = make(k, () => []); a.slice(1).forEach(m => e.v.push(m)); return e.v.length; }
    case 'LTRIM': { const e = ent(k); if (e && Array.isArray(e.v)) { const s = Number(a[1]), t = Number(a[2]); e.v = e.v.slice(s, t < 0 ? e.v.length + t + 1 : t + 1); } return 'OK'; }
    case 'LRANGE': { const e = ent(k); if (!e || !Array.isArray(e.v)) return []; const s = Number(a[1]), t = Number(a[2]); return e.v.slice(s, t < 0 ? e.v.length + t + 1 : t + 1); }
    case 'LLEN': { const e = ent(k); return e && Array.isArray(e.v) ? e.v.length : 0; }
    case 'LREM': { const e = ent(k); if (!e || !Array.isArray(e.v)) return 0; const b = e.v.length; e.v = e.v.filter(x => x !== a[2]); return b - e.v.length; }
    case 'SCAN': { const i = a.findIndex(x => x.toUpperCase() === 'MATCH'); const re = glob(i >= 0 ? a[i + 1] : '*'); return ['0', [...store.keys()].filter(x => ent(x) && re.test(x))]; }
    case 'KEYS': { const re = glob(k); return [...store.keys()].filter(x => ent(x) && re.test(x)); }
    default: throw new Error('dev redis: 未対応の命令 ' + op);
  }
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if (String(url).startsWith(process.env.KV_REST_API_URL)) {
    let result, status = 200;
    try {
      const body = JSON.parse(opt.body);
      result = Array.isArray(body[0]) ? body.map(c => ({ result: run(c) })) : { result: run(body) };
    } catch (e) { status = 400; result = { error: String(e.message) }; }
    return { ok: status === 200, status, json: async () => result, text: async () => JSON.stringify(result) };
  }
  // 手元の試験から、外のサービスは呼ばない
  throw new Error('dev: 外への通信は止めています ' + String(url).slice(0, 60));
};
void realFetch;

// ---------------- 配る ----------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    const name = u.pathname.slice(5).replace(/\/+$/, '');
    const file = path.join(ROOT, 'api', name + '.js');
    if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    req.query = Object.fromEntries(u.searchParams);
    if (raw && /json/.test(req.headers['content-type'] || '')) { try { req.body = JSON.parse(raw); } catch (_) { req.body = {}; } }
    else if (raw) req.body = raw;
    res.status = code => { res.statusCode = code; return res; };
    res.json = obj => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(obj)); return res; };
    res.send = body => { res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); return res; };
    res.redirect = (a, b) => { res.statusCode = typeof a === 'number' ? a : 307; res.setHeader('Location', typeof a === 'number' ? b : a); res.end(); return res; };
    try { await require(file)(req, res); }
    catch (e) { console.error('[dev]', name, String(e && e.message).split('\n')[0]); if (!res.writableEnded) { res.statusCode = 500; res.end('error'); } }
    return;
  }
  let p = path.normalize(decodeURIComponent(u.pathname));
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT + path.sep) || /(^|\/)(\.|node_modules\/|api\/)/.test(p.slice(1)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log('dev: http://localhost:' + PORT + '（データはメモリの中だけ）'));
