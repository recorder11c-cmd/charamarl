// お年玉くじ（2027年の正月）
//   POST {action:'draw', d:<端末ID>} → くじを1回引く。同じ端末は、何度呼んでも最初の結果が返る（again:true）
//     返り値 {state:'open', result:'win'|'lose', code, amount_off, expires:<ISO>}
//       win  = キャンバスアート1点ぶん（¥3,300）が引かれる番号。1本ずつ別の番号・1回きり
//       lose = ¥300引きの番号。どの商品にも使える。全員同じ番号で、使える回数に上限がある（上限に届いたあとは code:null）
//     期間の外は {state:'before'} / {state:'ended'}。同じ回線から引きすぎたときは {state:'limit'}
//   GET ?summary（運営のみ）→ 日ごとの引いた数・当たりの数・番号が使われた数。端末ID・IP・番号は返さない
//
// 当たりは期間を通して WIN_TOTAL 本・1日1本まで・同じ回線に2本は出さない。本数はサーバー側で数える。
// 割引分は CHARAMARL が持つ（作家の取り分は定価で計算する）。
const crypto = require('crypto');
const Stripe = require('stripe');
const { redis, clientIp, overLimit, serverError } = require('./_lib/admin.js');

const DAY = 86400e3, JST = 9 * 3600e3;
const START = Date.UTC(2027, 0, 1, 15, 0, 0);            // 2027-01-02 00:00（日本時間）
const END = Date.UTC(2027, 0, 7, 15, 0, 0);              // 2027-01-08 00:00（日本時間）＝ 1/7 23:59 まで
const USE_BY = Date.UTC(2027, 0, 31, 14, 59, 59) / 1000; // 番号が使えるのは 2027-01-31 23:59 まで
const KEEP = 40 * 86400;                                 // 記録を持っておく秒数

const WIN_TOTAL = 3, WIN_OFF = 3300;
const LOSE_OFF = 300, LOSE_MAX = 100, LOSE_CODE = 'OTOSHIDAMA300';
const WIN_MIN = 3300;          // 当たりの番号は、合計がこの額以上のときに使える
const LOSE_MIN = 0;            // ¥300引きの番号に要る合計額（0＝1点から使える）
const IP_PER_DAY = 5;          // 同じ回線から1日に引ける回数

const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randCode = n => Array.from(crypto.randomBytes(n), b => ALNUM[b % ALNUM.length]).join('');
const jstDay = ts => new Date(ts + JST).toISOString().slice(0, 10);
const iso = sec => new Date(sec * 1000).toISOString();

// 当たりが出はじめる時刻（1本ごと）。外から読めないよう、サーバーの秘密の値から作る。
function releaseTimes() {
  const secret = process.env.STRIPE_SK;
  if (!secret) return [];
  return Array.from({ length: WIN_TOTAL }, (_, k) => {
    const h = crypto.createHmac('sha256', secret).update('otoshidama2027:' + k).digest();
    return START + k * 2 * DAY + 9 * 3600e3 + (h.readUInt32BE(0) % (12 * 60)) * 60e3;
  });
}

async function issueWin(stripe) {
  const coupon = await stripe.coupons.create({ amount_off: WIN_OFF, currency: 'jpy', duration: 'once', name: 'お年玉くじ 当たり キャンバスアート1点' });
  let promo = null;
  for (let i = 0; i < 3 && !promo; i++) {
    try { promo = await stripe.promotionCodes.create({ promotion: { type: 'coupon', coupon: coupon.id }, code: 'FUKU' + randCode(8), max_redemptions: 1, expires_at: USE_BY, restrictions: { minimum_amount: WIN_MIN, minimum_amount_currency: 'jpy' } }); }
    catch (e) { if (i === 2) throw e; }
  }
  return promo;
}

// ハズレの番号（全員同じ）。無ければ作る。使い切られていたら false。
async function loseReady(stripe) {
  const cached = await redis('GET', 'oty:lose');
  if (cached) return cached === 'ok';
  let p = (await stripe.promotionCodes.list({ code: LOSE_CODE, limit: 1 })).data[0];
  if (!p) {
    const coupon = await stripe.coupons.create({ amount_off: LOSE_OFF, currency: 'jpy', duration: 'once', name: `お年玉くじ ¥${LOSE_OFF}引き` });
    try { p = await stripe.promotionCodes.create({ promotion: { type: 'coupon', coupon: coupon.id }, code: LOSE_CODE, max_redemptions: LOSE_MAX, expires_at: USE_BY, ...(LOSE_MIN > 0 ? { restrictions: { minimum_amount: LOSE_MIN, minimum_amount_currency: 'jpy' } } : {}) }); }
    catch (_) { p = (await stripe.promotionCodes.list({ code: LOSE_CODE, limit: 1 })).data[0]; }   // 同時に作られていたら、そちらを使う
  }
  const ok = !!(p && p.active);
  await redis('SET', 'oty:lose', ok ? 'ok' : 'out', 'EX', '600');
  return ok;
}

// 当たりの枠を取る。取れたら true（このあと番号を作れなかったら giveBack で返す）
async function takeWin(now, day, ip) {
  const released = releaseTimes().filter(t => now >= t).length;
  if (!released) return false;
  if ((Number(await redis('GET', 'oty:wins')) || 0) >= released) return false;
  if (await redis('GET', `oty:winip:${ip}`)) return false;
  if ((await redis('SET', `oty:winday:${day}`, '1', 'NX', 'EX', String(KEEP))) !== 'OK') return false;
  const n = Number(await redis('INCR', 'oty:wins'));
  if (n > released || n > WIN_TOTAL) { await giveBack(day); return false; }
  return true;
}
async function giveBack(day) { await redis('DECR', 'oty:wins'); await redis('DEL', `oty:winday:${day}`); }

const pub = rec => ({ state: 'open', result: rec.result, code: rec.code || null, amount_off: rec.amount_off, expires: rec.expires });

async function summary(res) {
  const days = [];
  for (let t = START; t < END; t += DAY) days.push(jstDay(t));
  const [draws, wins, raw] = await Promise.all([
    redis('MGET', ...days.map(d => `oty:n:draw:${d}`)),
    redis('GET', 'oty:wins'),
    redis('LRANGE', 'oty:winlog', '0', '19'),
  ]);
  const stripe = Stripe(process.env.STRIPE_SK);
  const winList = [];
  for (const x of raw || []) {
    let j; try { j = JSON.parse(x); } catch (_) { continue; }
    let used = null;
    try { used = (await stripe.promotionCodes.retrieve(j.promo_id)).times_redeemed > 0; } catch (_) {}
    winList.push({ ts: new Date(j.ts + JST).toISOString().replace('T', ' ').slice(0, 16) + ' JST', used });
  }
  let lose = null;
  try { const p = (await stripe.promotionCodes.list({ code: LOSE_CODE, limit: 1 })).data[0]; if (p) lose = { used: p.times_redeemed, max: p.max_redemptions, active: p.active }; } catch (_) {}
  return res.status(200).json({
    period: { start: iso(START / 1000), end: iso(END / 1000), use_by: iso(USE_BY) },
    draws: Object.fromEntries(days.map((d, i) => [d, Number((draws || [])[i]) || 0])),
    wins: { count: Number(wins) || 0, total: WIN_TOTAL, list: winList.reverse() },
    lose,
  });
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const { isAdminReq } = require('./_lib/admin.js');
    if ((req.query || {}).summary === undefined || !(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
    try { return await summary(res); } catch (e) { return serverError(res, e, 'otoshidama.js'); }
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });
  let b = req.body || {}; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { b = {}; } }
  if (b.action !== 'draw') return res.status(400).json({ error: 'bad action' });
  const d = String(b.d || '').replace(/[^a-z0-9]/gi, '').slice(0, 32);
  if (d.length < 8) return res.status(400).json({ error: 'bad device' });
  const now = handler.now();
  if (now < START) return res.status(200).json({ state: 'before' });
  if (now >= END) return res.status(200).json({ state: 'ended' });
  try {
    const ip = clientIp(req);
    if (await overLimit(`oty:${ip}`, 30, 600)) return res.status(429).json({ error: 'too many' });
    const keyD = `oty:d:${d}`;
    const prevRaw = await redis('GET', keyD);
    if (prevRaw) { try { return res.status(200).json(Object.assign({ again: true }, pub(JSON.parse(prevRaw)))); } catch (_) {} }
    // 同じ端末からの二重押しは、片方だけ通す
    if ((await redis('SET', `oty:lock:${d}`, '1', 'NX', 'EX', '30')) !== 'OK') return res.status(429).json({ error: 'busy' });
    const day = jstDay(now);
    const kIp = `oty:ipn:${day}:${ip}`;
    const nIp = Number(await redis('INCR', kIp));
    if (nIp === 1) await redis('EXPIRE', kIp, String(2 * 86400));
    if (nIp > IP_PER_DAY) { await redis('DEL', `oty:lock:${d}`); return res.status(200).json({ state: 'limit' }); }

    const stripe = Stripe(process.env.STRIPE_SK);
    let rec = null;
    if (await takeWin(now, day, ip)) {
      try {
        const promo = await issueWin(stripe);
        rec = { result: 'win', code: promo.code, amount_off: WIN_OFF, expires: iso(USE_BY), ts: now };
        await redis('SET', `oty:winip:${ip}`, '1', 'EX', String(KEEP));
        await redis('LPUSH', 'oty:winlog', JSON.stringify({ ts: now, promo_id: promo.id }));
      } catch (e) { await giveBack(day); console.error('[otoshidama.js] win', e); }   // 番号を作れなかったら枠を返して、ハズレにする
    }
    if (!rec) {
      let ok = false;
      try { ok = await loseReady(stripe); } catch (e) { console.error('[otoshidama.js] lose', e); }
      rec = { result: 'lose', code: ok ? LOSE_CODE : null, amount_off: LOSE_OFF, expires: iso(USE_BY), ts: now };
    }
    await redis('SET', keyD, JSON.stringify(rec), 'EX', String(KEEP));
    const kN = `oty:n:draw:${day}`;
    if (Number(await redis('INCR', kN)) === 1) await redis('EXPIRE', kN, String(90 * 86400));
    await redis('DEL', `oty:lock:${d}`);
    return res.status(200).json(pub(rec));
  } catch (e) {
    return serverError(res, e, 'otoshidama.js');
  }
}
handler.now = () => Date.now();
handler.config = { START, END, USE_BY, WIN_TOTAL, WIN_OFF, LOSE_OFF, LOSE_MAX, LOSE_CODE, IP_PER_DAY, releaseTimes };
module.exports = handler;
