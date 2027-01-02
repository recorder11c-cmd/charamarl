// api/out.js の単体テスト。偽の Redis で呼ぶので、外には何も送らない。
//   node --test api/_test/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.KV_REST_API_URL = 'https://kv.example';
process.env.KV_REST_API_TOKEN = 't';

// --- 偽の Redis（Upstash の REST と同じ形で答える） ---
let kv = new Map();
function kvCmd(c) {
  const [op, k, ...a] = c;
  switch (op) {
    case 'GET': return kv.has(k) ? kv.get(k) : null;
    case 'MGET': return [k, ...a].map(x => kv.has(x) ? kv.get(x) : null);
    case 'INCR': { const n = (Number(kv.get(k)) || 0) + 1; kv.set(k, String(n)); return n; }
    case 'HINCRBY': { const h = kv.get(k) || {}; h[a[0]] = (h[a[0]] || 0) + Number(a[1]); kv.set(k, h); return h[a[0]]; }
    case 'LRANGE': return (kv.get(k) || []).slice();
    case 'SCAN': { const re = new RegExp('^' + a[1].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'); return ['0', [...kv.keys()].filter(x => re.test(x))]; }
    default: throw new Error('偽の Redis が知らない命令: ' + op);
  }
}
global.fetch = async (url, o) => {
  if (url !== 'https://kv.example') throw new Error('テストから外へ通信してはいけない');
  return { ok: true, json: async () => ({ result: kvCmd(JSON.parse(o.body)) }) };
};

const out = require('../out.js');
const G = 'g0123456789ab';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const day = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');

function reset() {
  kv = new Map();
  kv.set(`gal:${G}`, JSON.stringify({ status: 'approved', link: 'https://shop.example/item', artistKey: 'tester', artist: 'Tester' }));
  kv.set('artist:tester', JSON.stringify({ home: 'https://home.example/' }));
}
async function call(query, headers, method) {
  const res = { code: 0, loc: '', body: null, h: {},
    status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; },
    setHeader(k, v) { this.h[k] = v; }, redirect(c, u) { this.code = c; this.loc = u; return this; } };
  await out({ method: method || 'GET', query, headers: headers || { 'user-agent': UA } }, res);
  return res;
}
const n = k => Number(kv.get(k)) || 0;

test('印の無いアクセスは、行き先には送るが送客に数えない', async () => {
  reset();
  const r = await call({ g: G });
  assert.equal(r.code, 302);
  assert.match(r.loc, /^https:\/\/shop\.example\/item\?/);
  assert.equal(n(`out:${G}`), 0);
  assert.equal(n('out:artist:tester'), 0);
  assert.equal(n('out:total'), 0);
  assert.equal(n(`outx:hum:d:${day}`), 1);   // 内わけには残す
  assert.equal(n(`outx:mark:d:${day}`), 0);
});

test('押された印（c=1）があれば数える', async () => {
  reset();
  const r = await call({ g: G, c: '1' });
  assert.equal(r.code, 302);
  assert.match(r.loc, /^https:\/\/shop\.example\/item\?/);
  assert.equal(n(`out:${G}`), 1);
  assert.equal(n('out:artist:tester'), 1);
  assert.equal(n('out:total'), 1);
  assert.equal(n(`outx:hum:d:${day}`), 1);
  assert.equal(n(`outx:mark:d:${day}`), 1);
});

test('巡回は、印が付いていても数えない', async () => {
  reset();
  const r = await call({ g: G, c: '1' }, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
  assert.equal(r.code, 302);
  assert.equal(n(`out:${G}`), 0);
  assert.equal(n('out:total'), 0);
  assert.equal(n(`outx:bot:d:${day}`), 1);
  assert.equal(n(`outx:hum:d:${day}`), 0);
});

test('下見（prefetch）と GET 以外は、印が付いていても数えない', async () => {
  reset();
  await call({ g: G, c: '1' }, { 'user-agent': UA, 'sec-purpose': 'prefetch' });
  await call({ g: G, c: '1' }, { 'user-agent': UA }, 'HEAD');
  assert.equal(n(`out:${G}`), 0);
  assert.equal(n('out:total'), 0);
});

test('作家の活動場所（a=）も同じ：印なしは数えない・印つきは数える', async () => {
  reset();
  let r = await call({ a: 'tester' });
  assert.equal(r.code, 302);
  assert.match(r.loc, /^https:\/\/home\.example\//);
  assert.equal(n('out:home:tester'), 0);
  assert.equal(n('out:total'), 0);
  r = await call({ a: 'tester', c: '1' });
  assert.equal(r.code, 302);
  assert.equal(n('out:home:tester'), 1);
  assert.equal(n('out:artist:tester'), 1);
  assert.equal(n('out:total'), 1);
});

test('c=1 以外の値は印にならない', async () => {
  reset();
  await call({ g: G, c: '2' });
  await call({ g: G, c: 'true' });
  assert.equal(n(`out:${G}`), 0);
});

test('数を読む口（counts=1）は、数え方の名前を返す', async () => {
  reset();
  await call({ g: G, c: '1' });
  const r = await call({ counts: '1' });
  assert.equal(r.code, 200);
  assert.equal(r.h['X-Out-Rule'], 'marked-only');
  assert.deepEqual(r.body, { [G]: 1 });
});
