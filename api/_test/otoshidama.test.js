// api/otoshidama.js の単体テスト。偽の stripe と偽の Redis で呼ぶので、外には何も送らない。
//   node --test api/_test/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.KV_REST_API_URL = 'https://kv.example';
process.env.KV_REST_API_TOKEN = 't';
process.env.STRIPE_SK = 'sk_dummy_for_test';
process.env.APPLY_KEY = 'admin-key-for-test';

// --- 偽の Redis（Upstash の REST と同じ形で答える） ---
let kv = new Map();
function kvCmd(c) {
  const [op, k, ...a] = c;
  switch (op) {
    case 'GET': return kv.has(k) ? kv.get(k) : null;
    case 'MGET': return [k, ...a].map(x => kv.has(x) ? kv.get(x) : null);
    case 'SET': if (a.includes('NX') && kv.has(k)) return null; kv.set(k, String(a[0])); return 'OK';
    case 'INCR': { const n = (Number(kv.get(k)) || 0) + 1; kv.set(k, String(n)); return n; }
    case 'DECR': { const n = (Number(kv.get(k)) || 0) - 1; kv.set(k, String(n)); return n; }
    case 'DEL': return kv.delete(k) ? 1 : 0;
    case 'EXPIRE': return 1;
    case 'LPUSH': { const l = kv.get(k) || []; l.unshift(a[0]); kv.set(k, l); return l.length; }
    case 'LTRIM': return 'OK';
    case 'LRANGE': return (kv.get(k) || []).slice(Number(a[0]), Number(a[1]) + 1);
    default: throw new Error('偽の Redis が知らない命令: ' + op);
  }
}
global.fetch = async (url, o) => {
  if (url !== 'https://kv.example') throw new Error('テストから外へ通信してはいけない');
  return { ok: true, json: async () => ({ result: kvCmd(JSON.parse(o.body)) }) };
};

// --- 偽の stripe ---
let promos = [], failCreate = false;
const fakeStripe = {
  coupons: { create: async p => ({ id: 'co_' + promos.length, ...p }) },
  promotionCodes: {
    create: async p => {
      if (failCreate) throw new Error('stripe down');
      if (promos.some(x => x.code === p.code)) throw new Error('code exists');
      const o = { id: 'promo_' + promos.length, active: true, times_redeemed: 0, ...p }; promos.push(o); return o;
    },
    list: async q => ({ data: promos.filter(x => x.code === q.code).slice(0, 1) }),
    retrieve: async id => promos.find(x => x.id === id),
  },
};
require.cache[require.resolve('stripe')] = { id: require.resolve('stripe'), filename: require.resolve('stripe'), loaded: true, exports: () => fakeStripe };

const handler = require('../otoshidama.js');
const C = handler.config;
const T = C.releaseTimes();
const HOUR = 3600e3, DAY = 24 * HOUR;

function reset() { kv = new Map(); promos = []; failCreate = false; }
async function call({ method = 'POST', body, ip = '203.0.113.1', at, headers = {}, query } = {}) {
  if (at !== undefined) handler.now = () => at;
  const out = { status: null, body: null };
  const res = { setHeader() {}, status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  await handler({ method, headers: Object.assign({ 'x-real-ip': ip }, headers), body, query, url: '/api/otoshidama' }, res);
  return out;
}
const draw = (d, o = {}) => call(Object.assign({ body: { action: 'draw', d } }, o));
const dev = n => 'device' + String(n).padStart(6, '0');

test('当たりが出はじめる時刻は3つ。1/2・1/4・1/6 の 9:00〜21:00（日本時間）', () => {
  assert.equal(T.length, 3);
  T.forEach((t, k) => {
    const from = C.START + k * 2 * DAY + 9 * HOUR;
    assert.ok(t >= from && t < from + 12 * HOUR, 'k=' + k);
  });
  assert.equal(new Date(C.START + 9 * HOUR).toISOString(), '2027-01-02T00:00:00.000Z');
  assert.equal(new Date(C.END + 9 * HOUR).toISOString(), '2027-01-08T00:00:00.000Z');
  assert.equal(new Date(C.USE_BY * 1000 + 9 * HOUR).toISOString(), '2027-01-31T23:59:59.000Z');
});

test('期間の前と後は引けない。番号も作らない', async () => {
  reset();
  let r = await draw(dev(1), { at: C.START - 1 });
  assert.deepEqual(r.body, { state: 'before' });
  r = await draw(dev(1), { at: C.END });
  assert.deepEqual(r.body, { state: 'ended' });
  assert.equal(promos.length, 0);
  assert.equal(kv.size, 0);
});

test('POST 以外・形のちがう呼び出しは通さない', async () => {
  reset();
  assert.equal((await call({ method: 'PUT', at: C.START })).status, 405);
  assert.equal((await call({ body: { action: 'x', d: dev(1) } })).status, 400);
  assert.equal((await draw('short')).status, 400);
  assert.equal((await call({ method: 'GET', query: {} })).status, 403);
  assert.equal((await call({ method: 'GET', query: { summary: '' } })).status, 403);
});

test('当たりの時刻の前はハズレ。¥300引きの番号（全員同じ）が返る', async () => {
  reset();
  const r = await draw(dev(1), { at: C.START + 60e3 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { state: 'open', result: 'lose', code: C.LOSE_CODE, amount_off: 300, expires: '2027-01-31T14:59:59.000Z' });
  assert.equal(promos.length, 1);
  assert.equal(promos[0].max_redemptions, C.LOSE_MAX);
  assert.equal(promos[0].expires_at, C.USE_BY);
  assert.deepEqual(promos[0].restrictions, { minimum_amount: 3300, minimum_amount_currency: 'jpy' });
  const r2 = await draw(dev(2), { ip: '203.0.113.2' });
  assert.equal(r2.body.code, C.LOSE_CODE);
  assert.equal(promos.length, 1, 'ハズレの番号は1本だけ作る');
});

test('同じ端末は、何度引いても最初の結果', async () => {
  reset();
  const a = await draw(dev(1), { at: T[0] + 1 });
  assert.equal(a.body.result, 'win');
  const b = await draw(dev(1), { at: T[0] + 5 * HOUR });
  assert.equal(b.body.again, true);
  assert.equal(b.body.code, a.body.code);
  assert.equal(promos.filter(p => p.code.startsWith('FUKU')).length, 1);
});

test('当たり：時刻を過ぎて最初の1人。1回きり・¥3,300引き・1/31 まで', async () => {
  reset();
  const r = await draw(dev(1), { at: T[0] + 1 });
  assert.equal(r.body.result, 'win');
  assert.match(r.body.code, /^FUKU[A-Z0-9]{8}$/);
  assert.equal(r.body.amount_off, 3300);
  const p = promos.find(x => x.code === r.body.code);
  assert.equal(p.max_redemptions, 1);
  assert.equal(p.expires_at, C.USE_BY);
  assert.deepEqual(p.restrictions, { minimum_amount: 3300, minimum_amount_currency: 'jpy' });
  // 同じ日の次の人はハズレ
  const r2 = await draw(dev(2), { ip: '203.0.113.2', at: T[0] + 2 });
  assert.equal(r2.body.result, 'lose');
});

test('当たりは1日1本まで・期間で3本まで・同じ回線に2本は出さない', async () => {
  reset();
  let n = 0, wins = [];
  // 1/2〜1/7 の毎日、2時間おきに、ちがう回線の人が引く
  for (let t = C.START; t < C.END; t += 2 * HOUR) {
    n++;
    const r = await draw(dev(n), { ip: '198.51.100.' + n, at: t });
    assert.equal(r.status, 200);
    if (r.body.result === 'win') wins.push(t);
  }
  assert.equal(wins.length, 3);
  const days = wins.map(t => new Date(t + 9 * HOUR).toISOString().slice(0, 10));
  assert.deepEqual(days, ['2027-01-02', '2027-01-04', '2027-01-06']);
  wins.forEach((t, k) => assert.ok(t >= T[k] && t < T[k] + 2 * HOUR));
  assert.equal(kv.get('oty:wins'), '3');
  assert.equal(promos.filter(p => p.code.startsWith('FUKU')).length, 3);
});

test('出なかった日のぶんは翌日に回る（1日1本は守る）', async () => {
  reset();
  // 1/2・1/3 はだれも引かない。1/4 の夜（2本ぶんが出ている）に続けて2人
  const t = C.START + 2 * DAY + 22 * HOUR;
  assert.equal((await draw(dev(1), { ip: '198.51.100.1', at: t })).body.result, 'win');
  assert.equal((await draw(dev(2), { ip: '198.51.100.2', at: t + 1 })).body.result, 'lose');
  assert.equal((await draw(dev(3), { ip: '198.51.100.3', at: t + 3 * HOUR })).body.result, 'win');   // 1/5
  assert.equal((await draw(dev(4), { ip: '198.51.100.4', at: t + 4 * HOUR })).body.result, 'lose');
});

test('当たった回線には、もう当たりを出さない', async () => {
  reset();
  assert.equal((await draw(dev(1), { at: T[0] + 1 })).body.result, 'win');
  assert.equal((await draw(dev(2), { at: T[1] + 1 })).body.result, 'lose');
  assert.equal((await draw(dev(3), { ip: '198.51.100.9', at: T[1] + 2 })).body.result, 'win');
});

test('同じ回線から1日に引けるのは5回まで。6回目は記録もしない', async () => {
  reset();
  for (let i = 1; i <= 5; i++) assert.equal((await draw(dev(i), { at: C.START + 1 })).body.state, 'open');
  const r = await draw(dev(6));
  assert.deepEqual(r.body, { state: 'limit' });
  assert.equal(kv.has('oty:d:' + dev(6)), false);
  assert.equal(kv.has('oty:lock:' + dev(6)), false);
  // 次の日はまた引ける
  assert.equal((await draw(dev(6), { at: C.START + DAY + 1 })).body.state, 'open');
});

test('当たりの番号を作れなかったら、枠を返してハズレにする', async () => {
  reset();
  await draw(dev(1), { at: C.START + 1 });            // ハズレの番号を先に作っておく
  failCreate = true;
  const r = await draw(dev(2), { ip: '198.51.100.2', at: T[0] + 1 });
  assert.equal(r.body.result, 'lose');
  assert.equal(kv.get('oty:wins'), '0');
  failCreate = false;
  assert.equal((await draw(dev(3), { ip: '198.51.100.3', at: T[0] + 2 })).body.result, 'win');
});

test('ハズレの番号が使い切られていたら、番号なしで返す', async () => {
  reset();
  await draw(dev(1), { at: C.START + 1 });
  promos[0].active = false; kv.delete('oty:lose');
  const r = await draw(dev(2), { ip: '198.51.100.2' });
  assert.deepEqual(r.body, { state: 'open', result: 'lose', code: null, amount_off: 300, expires: '2027-01-31T14:59:59.000Z' });
});

test('運営むけの数字：端末ID・IP・番号は入らない', async () => {
  reset();
  await draw(dev(1), { ip: '198.51.100.1', at: C.START + 1 });
  const w = await draw(dev(2), { ip: '198.51.100.2', at: T[0] + 1 });
  promos.find(p => p.code === w.body.code).times_redeemed = 1;
  const r = await call({ method: 'GET', query: { summary: '' }, headers: { 'x-admin-key': 'admin-key-for-test' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.draws['2027-01-02'], 2);
  assert.equal(Object.keys(r.body.draws).length, 6);
  assert.equal(r.body.wins.count, 1);
  assert.equal(r.body.wins.list.length, 1);
  assert.equal(r.body.wins.list[0].used, true);
  assert.deepEqual(r.body.lose, { used: 0, max: C.LOSE_MAX, active: true });
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes(w.body.code) && !text.includes('198.51.100') && !text.includes(dev(2)) && !text.includes('promo_'));
});
