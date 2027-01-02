// 送客計測リダイレクト: GET /api/out?g={galleryId}
// 承認済みギャラリー作品の外部リンクへ302リダイレクトしつつ、作品別・作家別の送客数をカウントする。
// URLはRedis上の登録リンクのみ(オープンリダイレクト防止のため to= は受け付けない)。
// カウント: out:{galleryId} / out:artist:{artistKey} / out:total
//
// 数えるのは「人が開いたとき」だけ（2026-12-17）。検索エンジンなどの巡回・リンクの下見・GET 以外は、行き先には送るが送客に数えない。
//   それまでは開かれた回数をそのまま数えていたので、巡回が作品ページをたどるたびに +1 されていた。
// 数えるのは「ページの上でボタンが押されたとき」だけ（2027-01-02）。押された印（c=1。js/ga.js が押した瞬間に付ける）の無いものは、
//   行き先には送るが送客に数えない。名前の分からない巡回が、印の無いまま数に入っていたため。それまでの累計は引いていない。
// 内わけ（日ごと・日本時間）は別の場所に持つ: outx:hum:d:{YYYYMMDD}（巡回ではなかった）/ outx:mark:d:{…}（そのうち、印つき＝送客に数えた）
//   / outx:bot:d:{…}（巡回）/ outx:bot:total / outx:bot:ua（巡回の種類ごと）
//   読む: GET /api/out?daily=1（運営だけ）

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...cmd) {
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!res.ok) throw new Error(`KV error ${res.status}`);
  return (await res.json()).result;
}

// 巡回の見分け。名前の分かるものは種類ごとに、それ以外の「〜bot／crawler／spider」などは other にまとめる（種類が際限なく増えないように）
const BOT_NAMES = ['googlebot', 'google-inspectiontool', 'googleother', 'adsbot', 'mediapartners', 'apis-google', 'feedfetcher', 'bingbot', 'bingpreview', 'msnbot',
  'yandex', 'baiduspider', 'duckduckbot', 'duckassistbot', 'slurp', 'sogou', 'applebot', 'petalbot', 'ahrefs', 'semrush', 'mj12bot', 'dotbot', 'dataforseo',
  'bytespider', 'gptbot', 'oai-searchbot', 'chatgpt-user', 'claudebot', 'claude-web', 'anthropic', 'perplexity', 'ccbot', 'amazonbot', 'meta-externalagent',
  'facebookexternalhit', 'facebot', 'twitterbot', 'slackbot', 'discordbot', 'telegrambot', 'whatsapp', 'linkedinbot', 'pinterestbot', 'line-poker', 'hatena',
  'ia_archiver', 'archive.org_bot', 'uptimerobot', 'pingdom', 'lighthouse', 'pagespeed', 'headlesschrome', 'phantomjs', 'vercel'];
const BOT_GENERIC = /(?<!cu)bot\b|crawl|spider|scraper|python-|curl\/|wget|go-http-client|java\/|okhttp|axios|node-fetch|undici|libwww|httpclient|scrapy|aiohttp|ruby|perl|php\//i;
function botKind(req) {
  if (req.method && req.method !== 'GET') return 'method';
  const h = req.headers || {};
  if (/prefetch|preview|prerender/i.test([h['sec-purpose'], h['purpose'], h['x-purpose'], h['x-moz']].filter(Boolean).join(' '))) return 'prefetch';
  const ua = String(h['user-agent'] || '').toLowerCase();
  if (!ua) return 'empty';
  for (const n of BOT_NAMES) if (ua.includes(n)) return n;
  return BOT_GENERIC.test(ua) ? 'other' : '';
}
const jstDay = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
// 内わけを書く。失敗しても行き先には送る
async function tally(kind, marked) {
  const d = jstDay();
  try {
    if (kind) await Promise.all([redis('INCR', `outx:bot:d:${d}`), redis('INCR', 'outx:bot:total'), redis('HINCRBY', 'outx:bot:ua', kind, 1)]);
    else await Promise.all([redis('INCR', `outx:hum:d:${d}`)].concat(marked ? [redis('INCR', `outx:mark:d:${d}`)] : []));
  } catch (e) {}
}

module.exports = async (req, res) => {
  if (!KV_URL || !KV_TOKEN) return res.status(503).json({ error: 'KV未設定' });
  try {
    // 公開用: 作品別の送客数のみ GET /api/out?counts=1 → { g123..: n, ... }
    if (req.query && req.query.counts) {
      let cursor = '0'; const keys = [];
      do {
        const r = await redis('SCAN', cursor, 'MATCH', 'out:g*', 'COUNT', '200');
        cursor = String(r[0]);
        keys.push(...r[1]);
      } while (cursor !== '0');
      const out = {};
      if (keys.length) {
        const vals = await redis('MGET', ...keys);
        keys.forEach((k, i) => { out[k.slice(4)] = Number(vals[i]) || 0; });
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('X-Out-Rule', 'marked-only');
      return res.status(200).json(out);
    }

    // 管理用: 日ごとの内わけ GET /api/out?daily=1 → { hum:{日:数}, mark:{…}, bot:{…}, botTotal, botUa:{種類:数} }
    if (req.query && req.query.daily) {
      const { isAdminReq } = require('./_lib/admin.js');
      if (!(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
      let cursor = '0'; const keys = [];
      do {
        const r = await redis('SCAN', cursor, 'MATCH', 'outx:*:d:*', 'COUNT', '200');
        cursor = String(r[0]);
        keys.push(...r[1]);
      } while (cursor !== '0');
      const o = { hum: {}, mark: {}, bot: {}, botTotal: 0, botUa: {} };
      if (keys.length) {
        const vals = await redis('MGET', ...keys);
        keys.forEach((k, i) => { const m = /^outx:(hum|mark|bot):d:(\d{8})$/.exec(k); if (m) o[m[1]][m[2]] = Number(vals[i]) || 0; });
      }
      o.botTotal = Number(await redis('GET', 'outx:bot:total')) || 0;
      const ua = (await redis('HGETALL', 'outx:bot:ua')) || [];
      for (let i = 0; i + 1 < ua.length; i += 2) o.botUa[ua[i]] = Number(ua[i + 1]) || 0;
      return res.status(200).json(o);
    }
    const bot = botKind(req), marked = String((req.query && req.query.c) || '') === '1';
    const counted = !bot && marked; // 送客に数えるのは、巡回ではなく、押された印のあるものだけ

    // 管理用: 集計一覧 GET /api/out?stats=1&key=...
    if (req.query && req.query.stats) {
      const { isAdminReq } = require('./_lib/admin.js');
      if (!(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
      let cursor = '0'; const keys = [];
      do {
        const r = await redis('SCAN', cursor, 'MATCH', 'out:*', 'COUNT', '200');
        cursor = String(r[0]);
        keys.push(...r[1]);
      } while (cursor !== '0');
      const out = {};
      if (keys.length) {
        const vals = await redis('MGET', ...keys);
        keys.forEach((k, i) => { out[k] = Number(vals[i]) || 0; });
      }
      return res.status(200).json(out);
    }

    // 作家共通（ホーム）: GET /api/out?a={artistKey} → artist:{key}.home へ。カウント out:home:{key} / out:artist:{key} / out:total
    const a = String((req.query && req.query.a) || '').toLowerCase();
    if (a) {
      // 作家キーは表示名そのまま(小文字)。' © + を含む名前(ink'z monster / dreamer© / yuo.+)が 400 になっていたので、長さと制御文字だけ見る(2026-10-17)
      if (a.length > 60 || /[\x00-\x1f<>"]/.test(a)) return res.status(400).json({ error: 'bad key' });
      const homeOf = async k => { try { return String((JSON.parse(await redis('GET', `artist:${k}`)) || {}).home || ''); } catch (e) { return ''; } };
      // 開けるリンクか。URL が2つつながって保存されているもの（https://a.example https://b.example が続いた形）は、開けない行き先になるので送らない
      const okHome = h => /^https?:\/\//.test(h) && !/[^\/]https?:\/\//i.test(h.split(/[?#]/)[0].slice(8));
      let key = a, home = await homeOf(a);
      // 画面は表示名（小文字）で呼ぶ。表示名とログイン名がちがう作家（例：表示名「ペロ猫ファクトリー」／ログイン名「オートミール」）は
      // artist:{表示名} が無く、活動場所へ行けずにトップへ戻っていた（2026-12-26）。その表示名の作品の持ち主（artistKey）の登録を引く。
      // gallery.js が画面に返す別名（artists[表示名]）と同じ引き方。数えるのは持ち主のキーの側。
      if (!okHome(home)) {
        try {
          const ids = (await redis('LRANGE', 'gal:ids', '0', '-1')) || [];
          const rows = ids.length ? await redis('MGET', ...ids.map(id => `gal:${id}`)) : [];
          const owners = [];
          for (const x of rows) { try { const w = JSON.parse(x); if (w && w.artistKey && w.status === 'approved' && String(w.artist || '').trim().toLowerCase() === a && !owners.includes(w.artistKey)) owners.push(w.artistKey); } catch (e) {} }
          for (const k of owners) { const h = await homeOf(k); if (okHome(h)) { key = k; home = h; break; } }
        } catch (e) {}
      }
      if (!okHome(home)) return res.redirect(302, 'https://charamarl.com/');
      if (counted) { try { await redis('INCR', `out:home:${key}`); await redis('INCR', `out:artist:${key}`); await redis('INCR', 'out:total'); } catch (e) {} }
      await tally(bot, marked);
      // Instagram / X はutmを読まないうえ、アプリのディープリンクが余計なクエリで崩れることがあるので付けない(2026-10-17)
      try { const u = new URL(home); if (!/(^|\.)(instagram\.com|x\.com|twitter\.com|threads\.net)$/.test(u.hostname) && !u.searchParams.has('utm_source')) { u.searchParams.set('utm_source', 'charamarl'); u.searchParams.set('utm_medium', 'referral'); } home = u.toString(); } catch (e) {}
      return res.redirect(302, home);
    }

    const g = String((req.query && req.query.g) || '');
    if (!/^g[a-f0-9]{12}$/.test(g)) return res.status(400).json({ error: 'bad id' });
    const raw = await redis('GET', `gal:${g}`);
    if (!raw) return res.redirect(302, 'https://charamarl.com/');
    const item = JSON.parse(raw);
    let link = String(item.link || '');
    if (item.status !== 'approved' || !/^https?:\/\//.test(link)) {
      return res.redirect(302, 'https://charamarl.com/');
    }
    // 計測(失敗してもリダイレクトは通す)。巡回と、押された印の無いものは数えない
    if (counted) {
      try {
        await redis('INCR', `out:${g}`);
        if (item.artistKey) await redis('INCR', `out:artist:${item.artistKey}`);
        await redis('INCR', 'out:total');
      } catch (e) {}
    }
    await tally(bot, marked);
    // utm付与(既にクエリがあるURLにも対応)
    try {
      const u = new URL(link);
      // Instagram / X はutmを付けない(ホームと同じ理由・2026-10-17)
      if (!/(^|\.)(instagram\.com|x\.com|twitter\.com|threads\.net)$/.test(u.hostname) && !u.searchParams.has('utm_source')) {
        u.searchParams.set('utm_source', 'charamarl');
        u.searchParams.set('utm_medium', 'referral');
      }
      link = u.toString();
    } catch (e) {}
    return res.redirect(302, link);
  } catch (e) {
    return require('./_lib/admin.js').serverError(res, e, 'out.js');
  }
};
