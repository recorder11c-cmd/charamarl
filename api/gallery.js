// ギャラリー投稿API (Vercel Blob + Upstash Redis)
// POST {action:'submit', title, desc, link, image} … 作品投稿（要ログイン、imageはdataURL）→ 審査待ちへ
// GET  ?status=approved                            … 公開中の作品一覧（誰でも）
// GET  ?mine=1                                     … 自分の投稿一覧（要ログイン）
// GET  ?status=pending&key=APPLY_KEY               … 審査待ち一覧（管理）
// POST {action:'approve'|'reject'|'remove', id, key:APPLY_KEY} … 審査/削除（管理）
//
// Redis: gal:{id}=JSON / gal:ids=IDリスト(新しい順) / react:extra=♥許可ID集合
// 画像: Vercel Blob (public) gallery/{id}.jpg

const crypto = require('crypto');
const { put, del } = require('@vercel/blob');
const { isAdminReq } = require('./_lib/admin.js');
const { loadArtists } = require('./artist.js'); // 作家ごとのホームリンク（公開一覧に同梱）

// 新しい投稿に付ける表示名。
// 管理側で表示名義を直した作家（例: アカウント名は会社名・表示はキャラクター名）が自分で追加投稿すると、
// アカウント名に戻って名前が2つに割れる。掲載中の作品がすべて同じ1つの表示名ならそれを引き継ぐ。
// 複数の名義で載せているアカウント（代行登録など）は、これまでどおりアカウント名。
function shownName(mine, accountName) {
  const names = [...new Set(mine.filter(a => a.status === 'approved' && a.artist).map(a => String(a.artist).trim()))];
  return names.length === 1 ? names[0] : accountName;
}

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const MAX_IMG_BYTES = 3.5 * 1024 * 1024;
const MAX_PER_USER = 20;
// DISCOVERのカテゴリチップと一致させること(index.htmlのdata-cat)
const CATS = ['ARTWORK','CHARACTER','PRODUCT','MAKING','EVENT','INTERVIEW'];

async function redis(...cmd) {
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!res.ok) throw new Error(`KV error ${res.status}`);
  return (await res.json()).result;
}

// auth.jsと同じセッション方式
async function currentUser(req) {
  const m = /(?:^|;\s*)cm_sess=([a-f0-9]{48})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const key = await redis('GET', `sess:${m[1]}`);
  if (!key) return null;
  const name = await redis('HGET', `user:${key}`, 'name');
  return name ? { key, name } : null;
}

const trim = (v, max) => String(v || '').trim().slice(0, max);

// 予約公開。publishAt(epoch ms) が未来のあいだは、承認済みでも公開一覧に出さない。
const isScheduled = (a) => Number(a && a.publishAt) > Date.now();
// 空文字・null は「予約なし＝すぐ公開」。過去の時刻もすぐ公開として扱う。
function readPublishAt(v) {
  if (v === '' || v === null) return 0;
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) && t > Date.now() ? t : 0;
}

async function loadAll() {
  // 上限なしで全件読む。200件どまりにしていたため、201点目の登録で古い作品が一覧から外れた（2026-12-24）。
  const ids = (await redis('LRANGE', 'gal:ids', '0', '-1')) || [];
  if (!ids.length) return [];
  const raw = await redis('MGET', ...ids.map(id => `gal:${id}`));
  return raw.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

// dataURL → {buf, contentType} 検証つき
function decodeImage(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100 || buf.length > MAX_IMG_BYTES) return null;
  const isJpeg = buf[0] === 0xFF && buf[1] === 0xD8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isWebp = buf.slice(8, 12).toString() === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) return null;
  return { buf, contentType: m[1] };
}

module.exports = async (req, res) => {
  if (!KV_URL || !KV_TOKEN) return res.status(503).json({ error: 'KV未設定' });

  try {
    if (req.method === 'GET') {
      const q = req.query || {};
      if (q.mine) {
        const u = await currentUser(req);
        if (!u) return res.status(401).json({ error: 'ログインしてください' });
        const list = (await loadAll()).filter(a => a.artistKey === u.key)
          .map(({ artistKey, ...pub }) => pub);
        return res.status(200).json({ list });
      }
      if (q.status === 'pending' || q.status === 'all') {
        if (!(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
        const list = (await loadAll()).filter(a => q.status === 'all' || a.status === 'pending');
        return res.status(200).json({ list });
      }
      // ログイン名（アカウントの名前）から、その人の公開中の作品の表示名を引く: GET ?who=名前 → { names:[…] }
      // 表示名とログイン名がちがう作家（例：ログイン名「だんな」／表示名「だんな🦆📷」）は、ログイン名で作家ページを開くと 0件になる（2026-12-26）。
      // 作家ページ（artist.html）が 0件のときにだけ呼ぶ。返すのは、公開中の作品にすでに出ている表示名だけ。
      // 前のログイン名でも引ける（adminrename が renamed:{前の名前} に新しい名前を残す。それより前に変えたぶんは RENAMED）。
      if (q.who) {
        const all = (await loadAll()).filter(a => a.status === 'approved' && !isScheduled(a));
        const namesOf = k => { const c = {}; for (const a of all) if (a.artistKey === k && a.artist) { const n = String(a.artist).trim(); c[n] = (c[n] || 0) + 1; } return Object.keys(c).sort((x, y) => c[y] - c[x]); };
        const k = String(q.who).trim().toLowerCase().slice(0, 60);
        let names = k ? namesOf(k) : [];
        if (k && !names.length) {
          const RENAMED = { '赤猫かるま': 'だんな' };
          let to = null; try { to = await redis('GET', `renamed:${k}`); } catch (e) {}
          to = to || RENAMED[k];
          if (to) names = namesOf(String(to));
        }
        return res.status(200).json({ names });
      }
      // 公開一覧（承認済みのみ・内部キーは出さない）
      // publishAt が未来の作品は、時刻が来るまでここに出さない（予約公開）。
      // 読むたびに判定するのでcronは要らない。取りこぼしも、ずれもない。
      const list = (await loadAll()).filter(a => a.status === 'approved' && !isScheduled(a))
        .map(({ artistKey, ...pub }) => pub);
      // 作家のホームリンク。画面側は artists[作家名の小文字] で引く（artistKey は小文字名）
      let artists = {}; try { artists = await loadArtists(); } catch (e) {}
      // 画面は表示名(artist)しか持たないので、表示名の小文字でも引けるように別名を足す（BeernoMocca ≠ "Beerno Mocca" 対策）
      const all = await loadAll();
      // 🔴 2026-10-10: 本人（アカウントのキー）の登録を、表示名側の登録より優先する。
      //    以前は「表示名側に既にあれば、そちらが勝つ」で、本人がマイページで保存しても公開側に反映されなかった
      //    （Beerno Mocca／Ink'z Monster／Selfie Bears／YUO.+／あめいメア）。
      //    ただし、1つのアカウントが複数の表示名の作品を持つとき（ahoyoung＝DinoRenny と ahoyoung）は、
      //    別々のブランドなので上書きしない。
      const brandsOf = {};
      for (const a of all) { if (a.artistKey && a.artist) (brandsOf[a.artistKey] = brandsOf[a.artistKey] || new Set()).add(String(a.artist).trim().toLowerCase()); }
      for (const a of all) {
        if (!(a.artistKey && artists[a.artistKey] && a.artist)) continue;
        const alias = String(a.artist).trim().toLowerCase();
        const single = brandsOf[a.artistKey] && brandsOf[a.artistKey].size === 1;
        if (!artists[alias] || (single && alias !== a.artistKey)) artists[alias] = artists[a.artistKey];
      }
      return res.status(200).json({ list, artists });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });
    const b = req.body || {};

    if (b.action === 'submit') {
      const u = await currentUser(req);
      if (!u) return res.status(401).json({ error: 'ログインしてください' });
      const title = trim(b.title, 60);
      const desc = trim(b.desc, 500);
      let link = trim(b.link, 300);
      const linkLabel = trim(b.linkLabel, 30); // 送客ボタンの文言（空ならURLから自動）
      if (!title) return res.status(400).json({ error: '作品タイトルを入力してください' });
      if (b.noAi !== true) return res.status(400).json({ error: '生成AIを使用していないことの確認が必要です' });
      if (link && !/^https?:\/\//.test(link)) link = 'https://' + link;
      const mine = (await loadAll()).filter(a => a.artistKey === u.key);
      if (mine.length >= MAX_PER_USER) return res.status(400).json({ error: `投稿は${MAX_PER_USER}件までです` });
      const img = decodeImage(b.image);
      if (!img) return res.status(400).json({ error: '画像を読み込めませんでした（jpeg/png/webp・3.5MBまで）' });

      const id = 'g' + crypto.randomBytes(6).toString('hex');
      const ext = img.contentType === 'image/png' ? 'png' : img.contentType === 'image/webp' ? 'webp' : 'jpg';
      const blob = await put(`gallery/${id}.${ext}`, img.buf, {
        access: 'public', contentType: img.contentType, addRandomSuffix: false,
      });
      const item = {
        id, title, desc, link, linkLabel,
        img: blob.url,
        cat: CATS.includes(b.cat) ? b.cat : 'ARTWORK',
        artist: shownName(mine, u.name), artistKey: u.key,
        aiFree: true, // 生成AI不使用の宣言済み
        status: 'pending', ts: Date.now(),
      };
      await redis('SET', `gal:${id}`, JSON.stringify(item));
      await redis('LPUSH', 'gal:ids', id);
      return res.status(200).json({ ok: true, id });
    }

    if (b.action === 'edit') {
      const u = await currentUser(req);
      if (!u) return res.status(401).json({ error: 'ログインしてください' });
      const id = trim(b.id, 20);
      const raw = await redis('GET', `gal:${id}`);
      if (!raw) return res.status(404).json({ error: 'not found' });
      const item = JSON.parse(raw);
      if (item.artistKey !== u.key) return res.status(403).json({ error: '自分の投稿のみ編集できます' });
      const title = trim(b.title, 60);
      if (!title) return res.status(400).json({ error: '作品タイトルを入力してください' });
      item.title = title;
      item.desc = trim(b.desc, 500);
      if (CATS.includes(b.cat)) item.cat = b.cat;
      let link = trim(b.link, 300);
      if (link && !/^https?:\/\//.test(link)) link = 'https://' + link;
      item.link = link;
      if (b.linkLabel !== undefined) item.linkLabel = trim(b.linkLabel, 30);
      if (b.image) { // 画像差し替えは再審査へ
        const img = decodeImage(b.image);
        if (!img) return res.status(400).json({ error: '画像を読み込めませんでした（jpeg/png/webp・3.5MBまで）' });
        const ext = img.contentType === 'image/png' ? 'png' : img.contentType === 'image/webp' ? 'webp' : 'jpg';
        const oldImg = item.img;
        const blob = await put(`gallery/${id}_${Date.now()}.${ext}`, img.buf, {
          access: 'public', contentType: img.contentType, addRandomSuffix: false,
        });
        item.img = blob.url;
        if (item.status === 'approved') {
          item.status = 'pending';
          await redis('SREM', 'react:extra', id);
        }
        try { await del(oldImg); } catch (_) {}
      }
      item.edited = Date.now();
      await redis('SET', `gal:${id}`, JSON.stringify(item));
      return res.status(200).json({ ok: true, status: item.status });
    }

    // 以下は管理操作
    if (!(await isAdminReq(req))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = trim(b.id, 20);
    const raw = await redis('GET', `gal:${id}`);
    if (!raw) return res.status(404).json({ error: 'not found' });
    const item = JSON.parse(raw);

    if (b.action === 'setcat') { // 管理側でカテゴリを最終決定
      if (!CATS.includes(b.cat)) return res.status(400).json({ error: 'bad cat' });
      item.cat = b.cat;
      await redis('SET', `gal:${id}`, JSON.stringify(item));
      return res.status(200).json({ ok: true, cat: item.cat });
    }

    if (b.action === 'update') { // 管理側で作品情報・画像を更新（本人依頼の代行用・再審査なし）
      if (b.title) item.title = trim(b.title, 60);
      if (b.artist) item.artist = trim(b.artist, 40);       // 表示名義の修正
      if (b.artistKey) item.artistKey = trim(b.artistKey, 60); // 所有アカウントの移管（キー=小文字名）
      // 掲載日を実際の日付に直す。
      // 🔴 NEWバッジは ts が7日以内かどうかで出る（index.html）。
      //    過去のもの（昔のnote記事など）をあとから登録すると、古い内容に NEW が付く。
      //    2026-09-25、8/19と8/25のnoteを登録したら両方NEWになった。
      if (b.ts !== undefined) { const t = Number(b.ts); if (t > 0) item.ts = t; }
      if (b.desc !== undefined) item.desc = trim(b.desc, 500);
      if (b.linkLabel !== undefined) item.linkLabel = trim(b.linkLabel, 30);
      if (b.link !== undefined) {
        let link = trim(b.link, 300);
        if (link && !/^https?:\/\//.test(link)) link = 'https://' + link;
        item.link = link;
      }
      if (b.image) {
        const img = decodeImage(b.image);
        if (!img) return res.status(400).json({ error: '画像を読み込めませんでした（jpeg/png/webp・3.5MBまで）' });
        const ext = img.contentType === 'image/png' ? 'png' : img.contentType === 'image/webp' ? 'webp' : 'jpg';
        const oldImg = item.img;
        const blob = await put(`gallery/${id}_${Date.now()}.${ext}`, img.buf, {
          access: 'public', contentType: img.contentType, addRandomSuffix: false,
        });
        item.img = blob.url;
        try { await del(oldImg); } catch (_) {}
      }
      item.edited = Date.now();
      await redis('SET', `gal:${id}`, JSON.stringify(item));
      return res.status(200).json({ ok: true, img: item.img });
    }

    // 公開を取り消して「審査待ち」に戻す（管理）。
    // reject は作家のマイページに「見送り」と出てしまうので、公開順を待ってもらう作品には使わない。
    // 例: 1週間に1点ずつ出す約束をしている作家の、2点目以降。
    if (b.action === 'unapprove') {
      item.status = 'pending';
      delete item.publishAt;
      await redis('SET', `gal:${id}`, JSON.stringify(item));
      await redis('SREM', 'react:extra', id);
      return res.status(200).json({ ok: true, status: item.status });
    }

    if (b.action === 'approve' || b.action === 'reject') {
      item.status = b.action === 'approve' ? 'approved' : 'rejected';
      // 承認と同時に公開日時を決められる。1週間に1点ずつ出す約束の作家のため。
      // publishAt を送らなければ、いまの予約はそのまま。'' を送ると予約を消してすぐ公開。
      if (b.action === 'approve' && b.publishAt !== undefined) {
        const at = readPublishAt(b.publishAt);
        if (at) item.publishAt = at; else delete item.publishAt;
      }
      if (b.action === 'reject') delete item.publishAt;
      await redis('SET', `gal:${id}`, JSON.stringify(item));
      await redis(b.action === 'approve' ? 'SADD' : 'SREM', 'react:extra', id);
      return res.status(200).json({ ok: true, status: item.status, publishAt: item.publishAt || null });
    }

    if (b.action === 'remove') {
      await redis('DEL', `gal:${id}`, `art:${id}:likes`, `art:${id}:saves`);
      await redis('LREM', 'gal:ids', '0', id);
      await redis('SREM', 'react:extra', id);
      try { await del(item.img); } catch (_) {}
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'bad action' });
  } catch (e) {
    return require('./_lib/admin.js').serverError(res, e, 'gallery.js');
  }
};
