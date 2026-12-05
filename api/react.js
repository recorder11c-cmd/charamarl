// いいね/保存の集計API (Vercel KV / Upstash Redis REST)
// GET  /api/react            → 全作品のカウント { roar:{likes,saves}, ... }
// GET  /api/react?id=roar    → 単品 { likes, saves }
// POST /api/react {id, type:'like'|'save', op:'add'|'remove'} → { count }
//   ms:1 を付けた作品へのいいねは、累計が節目に届いたとき1回だけ { count, milestone } を返す
// GET  /api/react?milestone=1 → 節目の記録（管理者だけ）
//
// 必要な環境変数(VercelのStorage連携で自動追加):
//   KV_REST_API_URL / KV_REST_API_TOKEN  (または UPSTASH_REDIS_REST_URL / _TOKEN)

const ART_IDS = [
  'roar','worldcup','90s','nodino', // ギャラリーアート
  'sue','putti','mossun','gmc',                          // キャラクター(TRENDINGランキング用)
];
// カラーリクエスト投票用ID（定番色以外の商品化リクエスト）
const COLOR_REQ = /^(sue|putti|mossun|gmc|ufoo|dogooooo)_[a-z]{2,15}$/;
const EXTRA_TAP = /^(crazy_tap|gotochi_tap|mony_tap)$/;
const FUNNEL = /^(sue|putti|mossun|gmc|ufoo|dogooooo|inkumo|danna|blockma|yurucrazy|kagechiyo_hoodie|dino_canvas|mony|pins)_(cart|buy|paid)$/; // 購入ファネル計測（paid=決済完了）
// 作家さんのキャンバス（characters/canvas*.html）の「今すぐ購入」。key は characters/canvas.json のもの（英小文字・数字・_）
const CANVAS_BUY = /^cv_[a-z0-9_]{2,40}_buy$/;
const INTEREST =/^(sue|putti|mossun|gmc|ufoo|dogooooo|inkumo|danna|blockma|yurucrazy|kagechiyo_hoodie|pins)_interest$/;
const COLOR_IDS = ['sue','putti','mossun','gmc'].flatMap(c =>
  ['red','yellow','green','cyan','blue','pink'].map(k => `${c}_${k}`));
// 投稿ギャラリー(api/gallery.js)で承認された作品IDは react:extra 集合で許可
async function isAllowedId(id) {
  if (ART_IDS.includes(id)) return true;
  if (COLOR_REQ.test(String(id))) return true;
  if (INTEREST.test(String(id))) return true;
  if (EXTRA_TAP.test(String(id))) return true;
  if (FUNNEL.test(String(id))) return true;
  if (CANVAS_BUY.test(String(id))) return true;
  if (!/^g[a-f0-9]{12}$/.test(String(id))) return false;
  return Number(await redis('SISMEMBER', 'react:extra', id)) === 1;
}

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...cmd) {
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!res.ok) throw new Error(`KV error ${res.status}`);
  const data = await res.json();
  return data.result;
}

// ===== 累計いいねの節目 =====
// 累計（GET /api/react の likes の合計。サイトの「累計いいね」と同じ数え方）が MS_N に届いた後、
// 最初に届いた「作品へのいいね」1件にだけ milestone を返す。記録は1回きり（SET NX）。
// 対象は、お知らせの画面を出せるページからのいいね（body.ms === 1）だけ。
const MS_N = 1000;
const MS_KEY = 'ms:like1000';
async function likeTotal() {
  const extra = (await redis('SMEMBERS', 'react:extra')) || [];
  const ids = [...ART_IDS, ...COLOR_IDS, ...extra];
  const vals = (await redis('MGET', ...ids.map(a => `art:${a}:likes`))) || [];
  return vals.reduce((sum, v) => sum + (Number(v) || 0), 0);
}
async function checkMilestone(req, id) {
  if (!(ART_IDS.includes(id) || /^g[a-f0-9]{12}$/.test(String(id)))) return null;
  if (Number(await redis('EXISTS', MS_KEY)) === 1) return null;
  const { clientIp } = require('./_lib/admin.js');
  // 連打で節目を狙う動きは対象から外す（いいね自体は数える）。同じ送り元から1時間に40回まで
  const rk = `rl:ms:${clientIp(req)}`;
  const recent = Number(await redis('INCR', rk)) || 0;
  if (recent === 1) await redis('EXPIRE', rk, '3600');
  if (recent > 40) return null;
  const n = await likeTotal();
  if (n < MS_N) return null;
  const code = require('crypto').randomBytes(4).toString('hex').toUpperCase();
  // recent1h = その送り元からの、直近1時間の作品へのいいねの回数（数字だけ。送り元そのものは残さない）
  const rec = { n, id, ts: Date.now(), code, recent1h: recent };
  const ok = await redis('SET', MS_KEY, JSON.stringify(rec), 'NX');
  return ok === 'OK' ? { goal: MS_N, n, ts: rec.ts, code } : null;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!KV_URL || !KV_TOKEN) {
    return res.status(503).json({ error: 'KV未設定' });
  }

  try {
    if (req.method === 'GET') {
      const { id, milestone } = req.query || {};
      if (milestone) {
        // 節目の記録（管理者だけ）
        if (!(await require('./_lib/admin.js').isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
        const raw = await redis('GET', MS_KEY);
        return res.status(200).json({ goal: MS_N, total: await likeTotal(), hit: raw ? JSON.parse(raw) : null });
      }
      if (id) {
        if (!(await isAllowedId(id))) return res.status(400).json({ error: 'unknown id' });
        const [likes, saves] = await Promise.all([
          redis('GET', `art:${id}:likes`),
          redis('GET', `art:${id}:saves`),
        ]);
        return res.status(200).json({ likes: Number(likes) || 0, saves: Number(saves) || 0 });
      }
      // 全件: 固定ID + 承認済み投稿IDをMGETでまとめて取得
      const extra = (await redis('SMEMBERS', 'react:extra')) || [];
      const allIds = [...ART_IDS, ...COLOR_IDS, ...extra];
      const keys = allIds.flatMap(a => [`art:${a}:likes`, `art:${a}:saves`]);
      const vals = await redis('MGET', ...keys);
      const out = {};
      allIds.forEach((a, i) => {
        out[a] = { likes: Number(vals[i * 2]) || 0, saves: Number(vals[i * 2 + 1]) || 0 };
      });
      return res.status(200).json(out);
    }

    if (req.method === 'POST') {
      const { id, type, op, ms } = req.body || {};
      if (!(await isAllowedId(id))) return res.status(400).json({ error: 'unknown id' });
      if (!['like', 'save'].includes(type)) return res.status(400).json({ error: 'bad type' });
      const key = `art:${id}:${type}s`;
      let count = await redis(op === 'remove' ? 'DECR' : 'INCR', key);
      count = Number(count) || 0;
      if (count < 0) { await redis('SET', key, '0'); count = 0; } // 負数ガード
      if (type === 'like' && op !== 'remove' && ms === 1) {
        // 節目の判定で失敗しても、いいね自体は成功として返す
        try {
          const milestone = await checkMilestone(req, id);
          if (milestone) return res.status(200).json({ count, milestone });
        } catch (e) { console.error('[react.js milestone]', e); }
      }
      return res.status(200).json({ count });
    }

    return res.status(405).json({ error: 'method not allowed' });
  } catch (e) {
    return require('./_lib/admin.js').serverError(res, e, 'react.js');
  }
};
