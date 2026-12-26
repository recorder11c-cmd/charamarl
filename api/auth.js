// 会員登録・ログインAPI (Vercel KV / Upstash Redis REST)
// POST /api/auth {action:'register', name, pass}      → { ok, name }（登録＋ログイン）
// POST /api/auth {action:'login', name, pass}          → { ok, name }
//   2段階認証を設定しているアカウントは { need2fa:true, ticket } が返る（まだログインしていない）
// POST /api/auth {action:'login2', ticket, code}       → { ok, name }（code＝認証アプリの6けた、または予備コード）
// POST /api/auth {action:'logout'}                     → { ok }
// POST /api/auth {action:'2fa_start', pass}            → { ok, secret, uri }（要ログイン・設定をはじめる）
// POST /api/auth {action:'2fa_enable', code}           → { ok, backup:[…10個] }（要ログイン・ここで有効になる）
// POST /api/auth {action:'2fa_disable', pass, code}    → { ok }（要ログイン）
// POST /api/auth {action:'2fa_backup', pass, code}     → { ok, backup:[…] }（要ログイン・予備コードの作り直し）
// POST /api/auth {action:'admin2fa_off', name}         → { ok }（運営。運営アカウント自身のぶんは管理キーだけ）
// POST /api/auth {action:'sync', likes:[], saves:[]}   → { ok }（コレクション保存・要ログイン）
// POST /api/auth {action:'delete', pass}               → { ok }（退会・要ログイン）
// POST /api/auth {action:'adminpass', name, key}       → { ok, temp }（パスワード再発行・管理）
// POST /api/auth {action:'adminrename', name, to, dry, overEmpty} → { ok, plan }（ログインの名前を変える・管理キーだけ。dry:true は数えるだけ）
// GET  /api/auth                                       → { user:{name}, likes, saves } or { user:null }
//
// セッション: httpOnlyクッキー cm_sess（60日）。パスワードはscryptハッシュ。
//
// 2026-10-13 IPA注意喚起を受けて追加:
//   - ログイン失敗の回数制限（ニックネームごと 15分で5回 / IPごと 15分で30回）。管理者名は外から推測できるため
//   - 新規登録の回数制限（IPごと 1時間で10件）
//   - ユーザーごとのセッション一覧 usess:{key}。パスワード変更・再発行・退会・管理削除で他のセッションを全部切る
//
// 2026-12-10 2段階認証（認証アプリの6けた＝TOTP）:
//   - 運営アカウント（ADMIN_USERS）は必須。2段階を通ったログイン（sess2:{token}）だけを運営として扱う（_lib/admin.js）
//   - ほかのアカウントは、マイページで希望する人だけ。付けていない人のログインは何も変わらない
//   - user:{key} に totp（秘密のキー）・totpStep（使ったコードの時刻の番号）・bk（予備コードのハッシュ）・bkSalt を足す
//   - コードの間違いは、アカウントごとに 15分で5回・24時間で15回まで
//   - スマホをなくしたとき：予備コード（1回ずつ・10個）。それも無ければ admin2fa_off で外して設定し直す

const crypto = require('crypto');

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const SESS_TTL = 60 * 60 * 24 * 60; // 60日

async function redis(...cmd) {
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!res.ok) throw new Error(`KV error ${res.status}`);
  return (await res.json()).result;
}

const { overLimit, peekLimit, clearLimit, clientIp, safeEqual, audit } = require('./_lib/admin.js');
const totp = require('./_lib/totp.js');
const MFA_TTL = 5 * 60;                               // パスワードのあと、コードを入れるまでの持ち時間（秒）
const MFA_FAIL = 5, MFA_WINDOW = 15 * 60;             // コードの間違い：15分で5回
const MFA_FAIL_DAY = 15, MFA_DAY = 24 * 60 * 60;      // 　　　　　　　　24時間で15回
const TOTP_FIELDS = ['totp', 'totpPending', 'totpStep', 'totpOn', 'bk', 'bkSalt'];
const E_WAIT = '間違いが続いたため、しばらく待ってからお試しください';
const hashPass = (pass, salt) => crypto.scryptSync(pass, salt, 64).toString('hex');
const passOk = (pass, obj) => !!(obj && obj.hash && obj.salt) && safeEqual(hashPass(String(pass || ''), obj.salt), obj.hash);

const LOGIN_FAIL_NAME = 5, LOGIN_FAIL_IP = 30, LOGIN_WINDOW = 15 * 60;
const REGISTER_IP = 10, REGISTER_WINDOW = 60 * 60;
const nameKey = n => String(n).trim().toLowerCase();
const validName = n => /^[^\s\/\\<>"'`]{2,20}$/.test(n);

function getSession(req) {
  const m = /(?:^|;\s*)cm_sess=([a-f0-9]{48})/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
function setCookie(res, token, maxAge) {
  res.setHeader('Set-Cookie',
    `cm_sess=${token}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`);
}
async function currentUser(req) {
  const token = getSession(req);
  if (!token) return null;
  const key = await redis('GET', `sess:${token}`);
  if (!key) return null;
  const name = await redis('HGET', `user:${key}`, 'name');
  return name ? { key, name, token } : null;
}
async function loadUser(key) {
  const raw = await redis('HGETALL', `user:${key}`);   // Upstashは ["field","value",...] 配列で返す
  const obj = {}; for (let i = 0; raw && i < raw.length; i += 2) obj[raw[i]] = raw[i + 1];
  return obj;
}
const mfaLocked = async key => (await peekLimit(`login2:${key}`, MFA_FAIL)) || (await peekLimit(`login2d:${key}`, MFA_FAIL_DAY));
async function mfaFailed(key) {
  await overLimit(`login2:${key}`, MFA_FAIL, MFA_WINDOW);
  await overLimit(`login2d:${key}`, MFA_FAIL_DAY, MFA_DAY);
}
async function mfaClear(key) { await clearLimit(`login2:${key}`); await clearLimit(`login2d:${key}`); }
// 認証アプリの6けた、または予備コードを確かめる。通ったコードは、もう使えないようにする。
async function check2fa(key, obj, code) {
  const c = String(code || '').trim().slice(0, 40);
  const step = totp.verify(obj.totp, c, obj.totpStep);
  if (step) { await redis('HSET', `user:${key}`, 'totpStep', String(step)); return { ok: true }; }
  const norm = totp.normBackup(c);
  if (norm && obj.bk && obj.bkSalt) {
    let list = []; try { list = JSON.parse(obj.bk) || []; } catch (_) {}
    const h = totp.hashBackup(norm, obj.bkSalt);
    const i = list.findIndex(x => safeEqual(String(x), h));
    if (i >= 0) {
      list.splice(i, 1);
      await redis('HSET', `user:${key}`, 'bk', JSON.stringify(list));
      return { ok: true, backup: true, backupLeft: list.length };
    }
  }
  return { ok: false };
}

// mfa=true は「2段階認証を通ったログイン」。sess2:{token} に印を残す
async function createSession(res, key, mfa) {
  const token = crypto.randomBytes(24).toString('hex');
  await redis('SET', `sess:${token}`, key, 'EX', String(SESS_TTL));
  if (mfa) await redis('SET', `sess2:${token}`, key, 'EX', String(SESS_TTL));
  await redis('SADD', `usess:${key}`, token);
  await redis('EXPIRE', `usess:${key}`, String(SESS_TTL));
  setCookie(res, token, SESS_TTL);
  return token;
}
// そのユーザーのセッションを（except 以外）すべて無効にする
async function killSessions(key, except) {
  const tokens = (await redis('SMEMBERS', `usess:${key}`)) || [];
  // 2026-10-13 以前のセッションは usess に載っていないので、sess:* を走査して拾う（変更・再発行時だけなので頻度は低い）
  let cursor = '0';
  do {
    const r = await redis('SCAN', cursor, 'MATCH', 'sess:*', 'COUNT', '500');
    cursor = String(r[0]);
    const ks = r[1] || [];
    if (ks.length) {
      const vals = await redis('MGET', ...ks);
      ks.forEach((k, i) => { if (vals[i] === key) { const t = k.slice(5); if (!tokens.includes(t)) tokens.push(t); } });
    }
  } while (cursor !== '0');
  const dead = tokens.filter(t => t !== except);
  if (dead.length) {
    await redis('DEL', ...dead.map(t => `sess:${t}`), ...dead.map(t => `sess2:${t}`));
    await redis('SREM', `usess:${key}`, ...dead);
  }
}

module.exports = async (req, res) => {
  if (!KV_URL || !KV_TOKEN) return res.status(503).json({ error: 'KV未設定' });

  try {
    // 管理者セッションで開いたときは key が空文字で来る。'||' で判定すると空文字が偽になり
    // この分岐に入らず、ユーザー一覧が黙って空で返ってしまうため「パラメータの有無」で判定する。
    // 管理用: 操作ログ（_lib/admin.js が記録する audit:log の新しい200件）
    if (req.method === 'GET' && req.query && 'audit' in req.query) {
      const { isAdminReq } = require('./_lib/admin.js');
      if (!(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
      const raw = (await redis('LRANGE', 'audit:log', '0', '199')) || [];
      const list = raw.map(x => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
      return res.status(200).json({ count: list.length, list });
    }

    if (req.method === 'GET' && req.query && ('key' in req.query || 'users' in req.query)) {
      // 管理用: 登録ユーザー一覧（APPLY_KEY または 管理者セッション）
      const { isAdminReq } = require('./_lib/admin.js');
      if (!(await isAdminReq(req))) {
        return res.status(403).json({ error: 'forbidden' });
      }
      let cursor = '0'; const keys = [];
      do {
        const r = await redis('SCAN', cursor, 'MATCH', 'user:*', 'COUNT', '200');
        cursor = String(r[0]);
        for (const k of r[1]) if (!k.endsWith(':col')) keys.push(k);
      } while (cursor !== '0');
      const users = [];
      for (const k of keys) {
        const [name, created, lastLogin, tt] = await redis('HMGET', k, 'name', 'created', 'lastLogin', 'totp');
        users.push({ name, created: Number(created) || 0, lastLogin: Number(lastLogin) || 0, twofa: !!tt });
      }
      users.sort((a, b) => b.created - a.created);
      return res.status(200).json({ count: users.length, users });
    }

    if (req.method === 'GET') {
      const u = await currentUser(req);
      if (!u) return res.status(200).json({ user: null });
      const { ADMIN_USERS } = require('./_lib/admin.js');
      const [col, flags, s2] = await Promise.all([
        redis('GET', `user:${u.key}:col`),
        redis('HMGET', `user:${u.key}`, 'totp', 'bk'),
        redis('GET', `sess2:${u.token}`),
      ]);
      const { likes = [], saves = [] } = col ? JSON.parse(col) : {};
      const user = { name: u.name, admin: ADMIN_USERS.includes(u.key), twofa: !!(flags && flags[0]) };
      if (user.twofa) { try { user.backupLeft = (JSON.parse(flags[1] || '[]') || []).length; } catch (_) { user.backupLeft = 0; } }
      if (user.admin) user.mfa = s2 === u.key;   // 運営の操作ができるのは、2段階を通ったログインだけ
      return res.status(200).json({ user, likes, saves });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });
    const b = req.body || {};

    if (b.action === 'register') {
      if (await overLimit(`register:${clientIp(req)}`, REGISTER_IP, REGISTER_WINDOW)) {
        return res.status(429).json({ error: '登録が集中しています。しばらくしてからお試しください' });
      }
      const name = String(b.name || '').trim();
      if (!validName(name)) return res.status(400).json({ error: 'ニックネームは2〜20文字（空白・記号の一部は不可）' });
      if (String(b.pass || '').length < 8) return res.status(400).json({ error: 'パスワードは8文字以上にしてください' });
      const key = nameKey(name);
      const exists = await redis('EXISTS', `user:${key}`);
      if (Number(exists)) return res.status(409).json({ error: 'そのニックネームは使われています' });
      const salt = crypto.randomBytes(16).toString('hex');
      await redis('HSET', `user:${key}`, 'name', name, 'salt', salt, 'hash', hashPass(b.pass, salt), 'created', String(Date.now()));
      await createSession(res, key);
      return res.status(200).json({ ok: true, name });
    }

    if (b.action === 'login') {
      const key = nameKey(String(b.name || ''));
      const ip = clientIp(req);
      // 総当たり対策: 失敗が続いたニックネーム / IP は一定時間ログインさせない（正しいパスワードでも）
      if (await peekLimit(`login:name:${key}`, LOGIN_FAIL_NAME) || await peekLimit(`login:ip:${ip}`, LOGIN_FAIL_IP)) {
        if (require('./_lib/admin.js').ADMIN_USERS.includes(key)) await audit(req, 'blocked', 'admin login lockout');
        return res.status(429).json({ error: 'ログインの失敗が続いたため、15分ほど待ってからお試しください' });
      }
      const u = await redis('HGETALL', `user:${key}`);
      // Upstashは ["field","value",...] 配列で返す
      const obj = {}; for (let i = 0; u && i < u.length; i += 2) obj[u[i]] = u[i + 1];
      if (!passOk(b.pass, obj)) {
        await overLimit(`login:name:${key}`, LOGIN_FAIL_NAME, LOGIN_WINDOW);
        await overLimit(`login:ip:${ip}`, LOGIN_FAIL_IP, LOGIN_WINDOW);
        if (require('./_lib/admin.js').ADMIN_USERS.includes(key)) await audit(req, 'denied', 'admin login failed');
        return res.status(401).json({ error: 'ニックネームかパスワードが違います' });
      }
      await clearLimit(`login:name:${key}`);
      if (obj.totp) { // 2段階認証あり：ここではログインさせず、コードの入力へ進める
        const ticket = crypto.randomBytes(24).toString('hex');
        await redis('SET', `mfa:${ticket}`, key, 'EX', String(MFA_TTL));
        return res.status(200).json({ need2fa: true, ticket });
      }
      if (require('./_lib/admin.js').ADMIN_USERS.includes(key)) await audit(req, 'login:' + key, 'password only (no 2fa yet)');
      // 最終ログインを残す。作家さんがダッシュボードを見ているかを知るため
      // （2026-09-21 追加。それまで created しか無く、誰が一度も入っていないか分からなかった）
      await redis('HSET', `user:${key}`, 'lastLogin', String(Date.now()));
      await createSession(res, key);
      return res.status(200).json({ ok: true, name: obj.name });
    }

    // 2段階め：パスワードが合ったあとの、6けた（または予備コード）
    if (b.action === 'login2') {
      const E_AGAIN = '時間が切れました。もう一度、ニックネームとパスワードからお試しください';
      const ticket = String(b.ticket || '');
      const key = /^[a-f0-9]{48}$/.test(ticket) ? await redis('GET', `mfa:${ticket}`) : null;
      if (!key) return res.status(401).json({ error: E_AGAIN, restart: true });
      const isAdmin = require('./_lib/admin.js').ADMIN_USERS.includes(key);
      if (await mfaLocked(key)) {
        if (isAdmin) await audit(req, 'blocked', 'admin 2fa lockout');
        return res.status(429).json({ error: E_WAIT });
      }
      const obj = await loadUser(key);
      if (!obj.totp) { await redis('DEL', `mfa:${ticket}`); return res.status(401).json({ error: E_AGAIN, restart: true }); }
      const r = await check2fa(key, obj, b.code);
      if (!r.ok) {
        await mfaFailed(key);
        if (isAdmin) await audit(req, 'denied', 'admin 2fa failed');
        return res.status(401).json({ error: 'コードが違います' });
      }
      await redis('DEL', `mfa:${ticket}`);
      await mfaClear(key);
      if (isAdmin) await audit(req, 'login:' + key, r.backup ? `2fa ok (backup code, ${r.backupLeft} left)` : '2fa ok');
      await redis('HSET', `user:${key}`, 'lastLogin', String(Date.now()));
      await createSession(res, key, true);
      const out = { ok: true, name: obj.name };
      if (r.backup) out.backupLeft = r.backupLeft;
      return res.status(200).json(out);
    }

    if (b.action === 'logout') {
      const token = getSession(req);
      if (token) {
        const k = await redis('GET', `sess:${token}`);
        await redis('DEL', `sess:${token}`, `sess2:${token}`);
        if (k) await redis('SREM', `usess:${k}`, token);
      }
      setCookie(res, 'x', 0);
      return res.status(200).json({ ok: true });
    }

    // 管理用: パスワードの再発行（本人が忘れた場合）
    // 仮パスワードを発行して返すだけ。本人には「ログインしたら必ず変えてください」と伝える。
    // ⚠️ 作品や♥・保存はそのまま残る（アカウントを作り直さないため）。
    if (b.action === 'adminpass') {
      const { isAdminReq } = require('./_lib/admin.js');
      if (!(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
      const key = nameKey(String(b.name || ''));
      if (!key) return res.status(400).json({ error: 'name が必要です' });
      if (!Number(await redis('EXISTS', `user:${key}`))) return res.status(404).json({ error: 'そのアカウントはありません' });
      const temp = crypto.randomBytes(6).toString('base64url'); // 8文字
      const salt = crypto.randomBytes(16).toString('hex');
      await redis('HSET', `user:${key}`, 'salt', salt, 'hash', hashPass(temp, salt));
      await killSessions(key, null);           // 乗っ取られていた場合に備え、既存のログインを全部切る
      await clearLimit(`login:name:${key}`);
      await mfaClear(key);
      return res.status(200).json({ ok: true, name: key, temp });
    }

    // 管理用: アカウント削除（代行用の仮アカウントの後始末など）
    // 本人のパスワードは不要。APPLY_KEY か管理者セッションが必要。
    if (b.action === 'admindel') {
      const { isAdminReq } = require('./_lib/admin.js');
      if (!(await isAdminReq(req))) return res.status(403).json({ error: 'forbidden' });
      const key = nameKey(String(b.name || ''));
      if (!key) return res.status(400).json({ error: 'name が必要です' });
      if (!Number(await redis('EXISTS', `user:${key}`))) return res.status(404).json({ error: 'そのアカウントはありません' });
      await killSessions(key, null);
      await redis('DEL', `user:${key}`, `user:${key}:col`, `usess:${key}`);
      return res.status(200).json({ ok: true, deleted: key });
    }

    // 管理用: 2段階認証を外す（本人がスマホも予備コードもなくした場合）
    // 外したあと、本人はパスワードだけで入れる。もう一度付けるかどうかは本人が決める（運営アカウントは必須）。
    // 🔴 運営アカウント自身のぶんは、管理キーでだけ外せる（運営アカウントのログインからは外せない）。
    if (b.action === 'admin2fa_off') {
      const { adminVia, ADMIN_USERS } = require('./_lib/admin.js');
      const via = await adminVia(req);
      if (!via) return res.status(403).json({ error: 'forbidden' });
      const key = nameKey(String(b.name || ''));
      if (!key) return res.status(400).json({ error: 'name が必要です' });
      if (!Number(await redis('EXISTS', `user:${key}`))) return res.status(404).json({ error: 'そのアカウントはありません' });
      if (ADMIN_USERS.includes(key) && via !== 'key') {
        return res.status(403).json({ error: '運営アカウントの2段階認証は、管理キーでだけ外せます' });
      }
      const had = await redis('HGET', `user:${key}`, 'totp');
      await redis('HDEL', `user:${key}`, ...TOTP_FIELDS);
      await killSessions(key, null);
      await mfaClear(key);
      await audit(req, via, '2fa off: ' + key);
      return res.status(200).json({ ok: true, name: key, was: !!had });
    }

    // 管理用: ログインの名前（ニックネーム）を変える。本人の依頼を受けて、運営が管理キーで実行する。
    //   POST {action:'adminrename', name:'いまの名前', to:'新しい名前', dry:true|false}
    //   dry:true は、何が動くかを数えて返すだけ（何も変えない）。まず dry で確かめてから、dry なしで実行する。
    // 移すもの：user:{key}（パスワード・2段階認証もそのまま）／user:{key}:col（♥・保存）／artist:{key}（活動場所のリンク）／
    //   seller:{key}（販売者の情報）／作品の artistKey／送客の数 out:artist:{key}・out:home:{key}
    // 変えないもの：作品の表示名（artist）。パスワード。過去の記録（linklog・audit）の中の古い名前。
    // 🔴 いまのログインは全部切れる。本人は、新しい名前と今までのパスワードで入り直す。
    // 🔴 運営アカウントの名前は変えられない（運営の判定が名前で決まっているため）。
    // 新しい名前が使われているとき（2026-12-26：本人が、付け替えの前に新しい名前で新規登録してしまった）：
    //   409 と一緒に、そのアカウントの様子（target：作られた時刻・♥と保存の数・作品の数など）を返す。秘密の値は返さない。
    //   作品・活動場所・販売者の情報・2段階認証のどれも無い「空のアカウント」なら canOverEmpty:true。
    //   overEmpty:true を付けると、空のアカウントに限って、それを消してから付け替える（♥と保存は足し合わせて残す）。
    //   空でなければ、overEmpty を付けても断る。
    if (b.action === 'adminrename') {
      const { adminVia, ADMIN_USERS } = require('./_lib/admin.js');
      const via = await adminVia(req);
      if (via !== 'key') return res.status(403).json({ error: 'forbidden' });
      const from = nameKey(String(b.name || '')), toName = String(b.to || '').trim(), to = nameKey(toName);
      if (!from || !to) return res.status(400).json({ error: 'name と to が必要です' });
      if (!validName(toName)) return res.status(400).json({ error: 'ニックネームは2〜20文字（空白・記号の一部は不可）' });
      if (ADMIN_USERS.includes(from) || ADMIN_USERS.includes(to)) return res.status(403).json({ error: '運営アカウントの名前は変えられません' });
      const obj = await loadUser(from);
      if (!obj.name) return res.status(404).json({ error: 'そのアカウントはありません' });
      const sameKey = from === to;                    // 大文字・小文字だけの変更
      const ids = (await redis('LRANGE', 'gal:ids', '0', '-1')) || [];
      const rows = ids.length ? await redis('MGET', ...ids.map(id => `gal:${id}`)) : [];
      const works = []; let toWorks = 0;
      ids.forEach((id, i) => { try { const w = JSON.parse(rows[i]); if (w && w.artistKey === from) works.push([id, w]); else if (w && w.artistKey === to) toWorks++; } catch (e) {} });
      let over = null, toCol = null;                  // over＝消してから付け替える「空のアカウント」の様子
      if (!sameKey) {
        const tu = await loadUser(to);
        const [tc, ta, ts] = await redis('MGET', `user:${to}:col`, `artist:${to}`, `seller:${to}`);
        if (tu.name) {
          let c = {}; try { c = JSON.parse(tc) || {}; } catch (e) {}
          const target = { name: tu.name, created: Number(tu.created) || 0, lastLogin: Number(tu.lastLogin) || 0,
            likes: (c.likes || []).length, saves: (c.saves || []).length, works: toWorks, artist: ta != null, seller: ts != null, twoFactor: !!tu.totp };
          const canOverEmpty = !toWorks && ta == null && ts == null && !tu.totp;
          if (!(b.overEmpty && canOverEmpty)) return res.status(409).json({ error: 'その名前は使われています', key: 'user', target, canOverEmpty });
          over = target; toCol = c;
        } else {
          for (const [k, v] of [['col', tc], ['artist', ta], ['seller', ts]]) if (v != null) return res.status(409).json({ error: 'その名前は使われています', key: k === 'col' ? 'user' : k });
          if (toWorks) return res.status(409).json({ error: 'その名前は使われています', key: 'works' });
        }
      }
      const [col, art, sel, oa, oh] = await redis('MGET', `user:${from}:col`, `artist:${from}`, `seller:${from}`, `out:artist:${from}`, `out:home:${from}`);
      const plan = { from, to, name: toName, works: works.length, col: col != null, artist: art != null, seller: sel != null,
        outArtist: Number(oa) || 0, outHome: Number(oh) || 0, twoFactor: !!obj.totp };
      if (over) plan.replaces = over;
      if (b.dry) return res.status(200).json({ ok: true, dry: true, plan });
      if (sameKey) {
        await redis('HSET', `user:${from}`, 'name', toName);
        await audit(req, via, 'rename(case): ' + from);
        return res.status(200).json({ ok: true, plan });
      }
      // 先に新しい側をすべて書き、書けたことを確かめてから、古い側を消す（途中で止まっても、古い名前でログインできる）
      const flat = []; for (const [k, v] of Object.entries(obj)) if (k !== 'name' && k !== 'totpPending') flat.push(k, v);
      let newCol = col;
      if (over) {                                     // 空のアカウントを先に消す。♥と保存は足し合わせる（200個まで）
        let c = {}; try { c = JSON.parse(col) || {}; } catch (e) {}
        const join = (x, y) => [...new Set([...(Array.isArray(x) ? x : []), ...(Array.isArray(y) ? y : [])])].slice(0, 200);
        const likes = join(c.likes, toCol.likes), saves = join(c.saves, toCol.saves);
        if (col != null || likes.length || saves.length) newCol = JSON.stringify({ likes, saves });
        await killSessions(to, null);
        await redis('DEL', `user:${to}`, `user:${to}:col`, `usess:${to}`);
        await clearLimit(`login:name:${to}`); await mfaClear(to);
      }
      await redis('HSET', `user:${to}`, 'name', toName, ...flat, 'renamedFrom', from, 'renamedAt', String(Date.now()));
      if (newCol != null) await redis('SET', `user:${to}:col`, newCol);
      if (art != null) await redis('SET', `artist:${to}`, art);
      if (sel != null) { await redis('SET', `seller:${to}`, sel); await redis('SADD', 'seller:index', to); }
      if (oa != null) await redis('SET', `out:artist:${to}`, oa);
      if (oh != null) await redis('SET', `out:home:${to}`, oh);
      const check = await loadUser(to);
      if (check.name !== toName || check.hash !== obj.hash || check.salt !== obj.salt) {
        return res.status(500).json({ error: '新しい名前の側を書けませんでした。古い名前はそのままです' });
      }
      for (const [id, w] of works) { w.artistKey = to; await redis('SET', `gal:${id}`, JSON.stringify(w)); }
      await killSessions(from, null);
      await redis('DEL', `user:${from}`, `user:${from}:col`, `usess:${from}`, `artist:${from}`, `seller:${from}`, `out:artist:${from}`, `out:home:${from}`);
      if (sel != null) await redis('SREM', 'seller:index', from);
      await clearLimit(`login:name:${from}`); await mfaClear(from);
      try { await redis('SET', `renamed:${from}`, to); await redis('DEL', `renamed:${to}`); } catch (e) {}   // 前の名前のリンクを作家ページへつなぐ（api/gallery ?who=）
      await audit(req, via, 'rename: ' + from + ' -> ' + to + (over ? ' (over empty)' : ''));
      return res.status(200).json({ ok: true, plan });
    }

    // 以下は要ログイン
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'ログインしてください' });

    if (b.action === 'passwd') { // パスワード変更
      const raw = await redis('HGETALL', `user:${u.key}`);
      const obj = {}; for (let i = 0; raw && i < raw.length; i += 2) obj[raw[i]] = raw[i + 1];
      if (!passOk(b.old, obj)) {
        return res.status(401).json({ error: '現在のパスワードが違います' });
      }
      if (String(b.new || '').length < 8) return res.status(400).json({ error: '新しいパスワードは8文字以上にしてください' });
      const salt = crypto.randomBytes(16).toString('hex');
      await redis('HSET', `user:${u.key}`, 'salt', salt, 'hash', hashPass(b.new, salt));
      await killSessions(u.key, u.token);      // この端末以外のログインを切る
      return res.status(200).json({ ok: true });
    }

    // ---- 2段階認証（認証アプリの6けた）。運営アカウントは必須、ほかは希望する人だけ ----
    const uAdmin = require('./_lib/admin.js').ADMIN_USERS.includes(u.key);
    if (b.action === '2fa_start') { // パスワードを確かめて、秘密のキーを作る（まだ有効ではない）
      if (await peekLimit(`2fa:pw:${u.key}`, MFA_FAIL)) return res.status(429).json({ error: E_WAIT });
      const obj = await loadUser(u.key);
      if (!passOk(b.pass, obj)) {
        await overLimit(`2fa:pw:${u.key}`, MFA_FAIL, MFA_WINDOW);
        return res.status(401).json({ error: 'パスワードが違います' });
      }
      if (obj.totp) return res.status(400).json({ error: 'すでに設定されています' });
      const secret = totp.newSecret();
      await redis('HSET', `user:${u.key}`, 'totpPending', secret);
      return res.status(200).json({ ok: true, secret, uri: totp.uri(obj.name || u.name, secret) });
    }
    if (b.action === '2fa_enable') { // 認証アプリの6けたが合ったら、ここで有効にする
      if (await peekLimit(`2fa:try:${u.key}`, 10)) return res.status(429).json({ error: E_WAIT });
      const obj = await loadUser(u.key);
      if (obj.totp) return res.status(400).json({ error: 'すでに設定されています' });
      if (!obj.totpPending) return res.status(400).json({ error: '先に「設定をはじめる」を押してください' });
      const step = totp.verify(obj.totpPending, b.code, 0);
      if (!step) {
        await overLimit(`2fa:try:${u.key}`, 10, MFA_WINDOW);
        return res.status(401).json({ error: 'コードが違います。認証アプリに出ている6けたを入れてください' });
      }
      const bk = totp.newBackup();
      await redis('HSET', `user:${u.key}`, 'totp', obj.totpPending, 'totpStep', String(step), 'totpOn', String(Date.now()),
        'bk', JSON.stringify(bk.hashes), 'bkSalt', bk.salt);
      await redis('HDEL', `user:${u.key}`, 'totpPending');
      await redis('SET', `sess2:${u.token}`, u.key, 'EX', String(SESS_TTL));   // この端末は、いま確かめたので通す
      await killSessions(u.key, u.token);                                       // ほかの端末のログインは切る
      await mfaClear(u.key);
      if (uAdmin) await audit(req, '2fa:' + u.key, 'enabled');
      return res.status(200).json({ ok: true, backup: bk.codes });
    }
    if (b.action === '2fa_disable' || b.action === '2fa_backup') { // 解除／予備コードの作り直し。パスワードとコードの両方が要る
      if ((await mfaLocked(u.key)) || (await peekLimit(`2fa:pw:${u.key}`, MFA_FAIL))) return res.status(429).json({ error: E_WAIT });
      const obj = await loadUser(u.key);
      if (!obj.totp) return res.status(400).json({ error: '2段階認証は設定されていません' });
      if (!passOk(b.pass, obj)) {
        await overLimit(`2fa:pw:${u.key}`, MFA_FAIL, MFA_WINDOW);
        return res.status(401).json({ error: 'パスワードが違います' });
      }
      const r = await check2fa(u.key, obj, b.code);
      if (!r.ok) { await mfaFailed(u.key); return res.status(401).json({ error: 'コードが違います' }); }
      await mfaClear(u.key);
      if (b.action === '2fa_backup') {
        const bk = totp.newBackup();
        await redis('HSET', `user:${u.key}`, 'bk', JSON.stringify(bk.hashes), 'bkSalt', bk.salt);
        if (uAdmin) await audit(req, '2fa:' + u.key, 'backup codes regenerated');
        return res.status(200).json({ ok: true, backup: bk.codes });
      }
      await redis('HDEL', `user:${u.key}`, ...TOTP_FIELDS);
      await redis('DEL', `sess2:${u.token}`);
      await killSessions(u.key, u.token);
      if (uAdmin) await audit(req, '2fa:' + u.key, 'disabled');
      return res.status(200).json({ ok: true });
    }

    if (b.action === 'sync') {
      const clean = a => [...new Set((Array.isArray(a) ? a : []).map(s => String(s).slice(0, 30)))].slice(0, 200);
      await redis('SET', `user:${u.key}:col`, JSON.stringify({ likes: clean(b.likes), saves: clean(b.saves) }));
      return res.status(200).json({ ok: true });
    }

    if (b.action === 'delete') {
      const obj = {}; const raw = await redis('HGETALL', `user:${u.key}`);
      for (let i = 0; raw && i < raw.length; i += 2) obj[raw[i]] = raw[i + 1];
      if (!passOk(b.pass, obj)) return res.status(401).json({ error: 'パスワードが違います' });
      await killSessions(u.key, null);
      await redis('DEL', `user:${u.key}`, `user:${u.key}:col`, `sess:${u.token}`, `sess2:${u.token}`, `usess:${u.key}`);
      setCookie(res, 'x', 0);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'bad action' });
  } catch (e) {
    return require('./_lib/admin.js').serverError(res, e, 'auth.js');
  }
};
