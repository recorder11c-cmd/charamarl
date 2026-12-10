// 2段階認証の通し試験。 node tools/test_2fa.js
//   手元の試験用サーバー（tools/dev_api.js）を立てて通す。データはメモリの中だけで、本番にはつながない。
const { spawn } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const R = require('path').resolve(__dirname, '..') + '/';
const totp = require(R + 'api/_lib/totp.js');
const PORT = 3005, B = 'http://127.0.0.1:' + PORT;
const KEYFILE = require('path').join(require('os').tmpdir(), 'cm_dev_key_' + process.pid + '.txt');

class Jar {
  constructor() { this.cookie = ''; }
  async req(path, { body, key } = {}) {
    const h = {};
    if (this.cookie) h.Cookie = this.cookie;
    if (key) h['X-Admin-Key'] = key;
    if (body) h['Content-Type'] = 'application/json';
    const r = await fetch(B + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie');
    if (sc) { const m = /cm_sess=([^;]*)/.exec(sc); if (m) this.cookie = /Max-Age=0/.test(sc) ? '' : 'cm_sess=' + m[1]; }
    let d = {}; try { d = await r.json(); } catch (_) {}
    return { s: r.status, d };
  }
  auth(body, key) { return this.req('/api/auth', { body, key }); }
  me() { return this.req('/api/auth').then(x => x.d.user); }
}
let pass = 0, ng = 0;
function ok(name, cond, extra) { if (cond) pass++; else ng++; console.log((cond ? '○ ' : '× ') + name + (cond || extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pw = () => crypto.randomBytes(9).toString('base64url');

(async () => {
  const srv = spawn('node', [R + 'tools/dev_api.js', String(PORT)], { env: Object.assign({}, process.env, { DEV_KEY_FILE: KEYFILE }), stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/auth'); break; } catch (_) { await sleep(100); } }
    const KEY = fs.readFileSync(KEYFILE, 'utf8');
    // 30秒の区切りをまたがないよう、区切りの頭まで待つ
    while ((Date.now() / 1000) % 30 > 8) await sleep(500);
    const S = Math.floor(Date.now() / 1000 / 30);
    const code = (secret, off) => totp.hotp(totp.b32decode(secret), S + off);

    // ---- 1. ふつうのアカウント：2段階なしは今までどおり ----
    const P1 = pw(), PA = pw();
    const u1 = new Jar();
    let r = await u1.auth({ action: 'register', name: 'TestUser', pass: P1 });
    ok('登録できる', r.s === 200 && r.d.ok);
    let me = await u1.me();
    ok('登録直後：twofa=false・admin=false', me && me.twofa === false && me.admin === false && !('mfa' in me), me);
    await u1.auth({ action: 'logout' });
    r = await u1.auth({ action: 'login', name: 'testuser', pass: P1 });
    ok('2段階なしのログインは、パスワードだけで入れる（今までどおり）', r.s === 200 && r.d.ok === true && !r.d.need2fa, r);
    r = await u1.auth({ action: 'login', name: 'testuser', pass: 'wrong-wrong' });
    ok('パスワード違いは 401', r.s === 401);

    // ---- 2. 運営アカウント：2段階を通すまで運営の操作はできない ----
    const a = new Jar();
    r = await a.auth({ action: 'register', name: 'ahoyoung', pass: PA });
    me = await a.me();
    ok('運営アカウント（未設定）：admin=true・mfa=false', me.admin === true && me.mfa === false && me.twofa === false, me);
    r = await a.req('/api/auth?users=1');
    ok('未設定の運営ログインでは、アカウント一覧は 403', r.s === 403, r);
    r = await a.req('/api/auth?audit=1');
    ok('未設定の運営ログインでは、操作ログも 403', r.s === 403);
    r = await a.req('/api/artist?log=1');
    ok('未設定の運営ログインでは、リンクの記録も 403', r.s === 403);
    r = await new Jar().req('/api/auth?users=1', { key: KEY });
    ok('管理キーの経路は、今までどおり通る', r.s === 200 && r.d.count === 2, r.s);
    ok('アカウント一覧に、秘密のキー・ハッシュは入っていない', !/totp"|hash|salt|bk/.test(JSON.stringify(r.d)));
    r = await new Jar().req('/api/auth?users=1', { key: 'x'.repeat(36) });
    ok('まちがった管理キーは 403', r.s === 403);

    // ---- 3. 設定 ----
    const a2 = new Jar();   // 運営の、別の端末のログイン（設定したら切れるはず）
    await a2.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    ok('別の端末もログイン中', !!(await a2.me()));
    r = await a.auth({ action: '2fa_enable', code: '123456' });
    ok('「はじめる」の前に有効にはできない', r.s === 400);
    r = await a.auth({ action: '2fa_start', pass: 'wrong-wrong' });
    ok('設定の開始：パスワード違いは 401', r.s === 401);
    r = await a.auth({ action: '2fa_start', pass: PA });
    ok('設定の開始：秘密のキーと otpauth のリンクが返る', r.s === 200 && /^[A-Z2-7]{32}$/.test(r.d.secret) && r.d.uri.startsWith('otpauth://totp/CHARAMARL:ahoyoung?secret=' + r.d.secret), r);
    const SA = r.d.secret;
    me = await a.me();
    ok('開始しただけでは、まだ有効でない', me.twofa === false && me.mfa === false);
    r = await a.auth({ action: '2fa_enable', code: '000000' === code(SA, -1) ? '111111' : '000000' });
    ok('ちがう6けたでは有効にならない', r.s === 401);
    r = await a.auth({ action: '2fa_enable', code: code(SA, -1) });
    ok('正しい6けたで有効になり、予備コードが10個返る', r.s === 200 && r.d.backup.length === 10 && new Set(r.d.backup).size === 10, r);
    const BK = r.d.backup;
    me = await a.me();
    ok('有効にした端末：twofa=true・mfa=true・予備10個', me.twofa === true && me.mfa === true && me.backupLeft === 10, me);
    ok('自分の情報に、秘密のキーは入っていない', !JSON.stringify(me).includes(SA));
    r = await a.req('/api/auth?users=1');
    ok('2段階を通した運営ログインで、アカウント一覧が見られる', r.s === 200 && r.d.users.find(x => x.name === 'ahoyoung').twofa === true, r.s);
    ok('有効にしたら、別の端末のログインは切れる', !(await a2.me()));
    r = await a.auth({ action: '2fa_start', pass: PA });
    ok('設定済みなら、開始は 400', r.s === 400);

    // ---- 4. ログイン（2段階め） ----
    await a.auth({ action: 'logout' });
    r = await a.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    ok('パスワードが合うと need2fa とチケットが返る', r.s === 200 && r.d.need2fa === true && /^[a-f0-9]{48}$/.test(r.d.ticket) && !r.d.ok, r);
    const T = r.d.ticket;
    ok('この時点では、まだログインしていない', !(await a.me()) && !a.cookie);
    r = await a.auth({ action: 'login2', ticket: 'f'.repeat(48), code: code(SA, 0) });
    ok('でたらめなチケットは 401（やり直し）', r.s === 401 && r.d.restart === true);
    r = await a.auth({ action: 'login2', ticket: T, code: code(SA, -1) });
    ok('設定で使ったコードは、もう使えない（使い回し不可）', r.s === 401 && !r.d.restart, r);
    r = await a.auth({ action: 'login2', ticket: T, code: code(SA, 0) });
    ok('正しい6けたでログインできる', r.s === 200 && r.d.ok && r.d.name === 'ahoyoung', r);
    me = await a.me();
    ok('ログイン後：mfa=true', me && me.mfa === true);
    r = await a.auth({ action: 'login2', ticket: T, code: code(SA, 1) });
    ok('使ったチケットは、もう使えない', r.s === 401 && r.d.restart === true);
    r = await a.req('/api/auth?audit=1');
    ok('操作ログに、運営の2段階の記録が残る', r.s === 200 && r.d.list.some(x => x.note === '2fa ok') && r.d.list.some(x => x.note === 'admin 2fa failed') && r.d.list.some(x => x.note === 'enabled'), r.d.list && r.d.list.slice(0, 6));

    // ---- 5. 予備コード ----
    const b = new Jar();
    r = await b.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    r = await b.auth({ action: 'login2', ticket: r.d.ticket, code: BK[0].toLowerCase() });
    ok('予備コードでログインできる（小文字でも可）・残り9', r.s === 200 && r.d.backupLeft === 9, r);
    const c = new Jar();
    r = await c.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    const T3 = r.d.ticket;
    r = await c.auth({ action: 'login2', ticket: T3, code: BK[0] });
    ok('同じ予備コードは2回使えない', r.s === 401);
    r = await c.auth({ action: 'login2', ticket: T3, code: BK[1].replace(/-/g, '') });
    ok('別の予備コードなら入れる（ハイフンなしでも可）・残り8', r.s === 200 && r.d.backupLeft === 8, r);
    r = await a.auth({ action: '2fa_backup', pass: PA, code: code(SA, 1) });
    ok('予備コードの作り直し（パスワード＋6けた）', r.s === 200 && r.d.backup.length === 10, r);
    const BK2 = r.d.backup;
    const d = new Jar();
    r = await d.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    r = await d.auth({ action: 'login2', ticket: r.d.ticket, code: BK[2] });
    ok('作り直したら、前の予備コードは使えない', r.s === 401);

    // ---- 6. 外す（運営アカウント自身のぶんは管理キーだけ） ----
    r = await a.auth({ action: 'admin2fa_off', name: 'ahoyoung' });
    ok('運営のログインからは、運営アカウントの2段階を外せない', r.s === 403, r);
    me = await a.me();
    ok('（外れていない）', me.twofa === true);
    r = await u1.auth({ action: 'admin2fa_off', name: 'ahoyoung' });
    ok('ふつうのアカウントからは、外す操作は 403', r.s === 403);

    // ふつうのアカウントが自分で付ける → 運営が外す
    r = await u1.auth({ action: '2fa_start', pass: P1 });
    const S1 = r.d.secret;
    ok('otpauth のリンクに、表示名が入る', r.d.uri.includes('CHARAMARL:TestUser?'));
    r = await u1.auth({ action: '2fa_enable', code: code(S1, -1) });
    ok('ふつうのアカウントも、自分で付けられる', r.s === 200 && r.d.backup.length === 10);
    const BKU = r.d.backup;
    me = await u1.me();
    ok('ふつうのアカウント：twofa=true・mfa の項目は無い', me.twofa === true && !('mfa' in me) && me.admin === false, me);
    r = await u1.req('/api/auth?users=1');
    ok('2段階を付けても、ふつうのアカウントは運営になれない', r.s === 403);
    await u1.auth({ action: 'logout' });
    r = await u1.auth({ action: 'login', name: 'TestUser', pass: P1 });
    ok('付けた人は、次から need2fa になる', r.d.need2fa === true);
    r = await a.auth({ action: 'admin2fa_off', name: 'TestUser' });
    ok('運営（2段階を通したログイン）は、ほかのアカウントの2段階を外せる', r.s === 200 && r.d.was === true, r);
    r = await u1.auth({ action: 'login', name: 'TestUser', pass: P1 });
    ok('外されたあとは、パスワードだけで入れる', r.s === 200 && r.d.ok === true && !r.d.need2fa);
    me = await u1.me();
    ok('外されたあと：twofa=false', me.twofa === false);

    // 本人が解除する
    r = await u1.auth({ action: '2fa_start', pass: P1 });
    const S2 = r.d.secret;
    ok('付け直すと、秘密のキーは新しくなる', S2 !== S1);
    r = await u1.auth({ action: '2fa_enable', code: code(S2, -1) });
    const BKV = r.d.backup;
    r = await u1.auth({ action: '2fa_disable', pass: P1, code: BKU[0] });
    ok('前の設定の予備コードでは解除できない', r.s === 401);
    r = await u1.auth({ action: '2fa_disable', pass: 'wrong-wrong', code: code(S2, 0) });
    ok('解除：パスワード違いは 401', r.s === 401);
    r = await u1.auth({ action: '2fa_disable', pass: P1, code: code(S2, 0) });
    ok('解除：パスワード＋6けたでできる', r.s === 200 && r.d.ok, r);
    me = await u1.me();
    ok('解除後：twofa=false・ログインは続いている', me && me.twofa === false);
    void BKV;

    // ---- 7. 活動場所のリンクが変わった記録 ----
    r = await u1.req('/api/artist', { body: { action: 'set', home: 'https://example.com/a', homeLabel: 'X' } });
    ok('活動場所を保存できる', r.s === 200, r);
    await u1.req('/api/artist', { body: { action: 'set', home: 'https://example.com/a', homeLabel: 'X' } });
    await u1.req('/api/artist', { body: { action: 'set', home: 'https://example.org/b', homeLabel: 'X' } });
    await new Jar().req('/api/artist', { body: { action: 'adminset', artistKey: 'testuser', home: 'https://example.com/c', homeLabel: 'Shop' }, key: KEY });
    r = await a.req('/api/artist?log=1');
    const L = r.d.list || [];
    ok('変わったときだけ残る（同じ内容の保存は残らない）：3件', r.s === 200 && L.length === 3, L);
    ok('新しい順・前→後・だれが、が分かる', L[0] && L[0].by === 'admin' && L[0].from === 'https://example.org/b' && L[0].to === 'https://example.com/c' && L[0].toLabel === 'Shop'
      && L[1].by === 'self' && L[1].from === 'https://example.com/a' && L[2].from === '' && L[2].artistKey === 'testuser', L);
    ok('記録に IP・端末は入っていない', !/ip|ua/.test(Object.keys(L[0] || {}).join(',')));
    r = await u1.req('/api/artist?log=1');
    ok('ふつうのアカウントは、記録を見られない', r.s === 403);
    r = await new Jar().req('/api/artist');
    ok('公開の一覧は今までどおり（記録のキーとぶつからない）', r.s === 200 && r.d.artists.testuser.home === 'https://example.com/c', r);

    // ---- 8. 間違いが続いたら止める → 管理キーで外して、設定し直す ----
    const e = new Jar();
    r = await e.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    const T5 = r.d.ticket;
    let codes401 = 0;
    for (let i = 0; i < 5; i++) { r = await e.auth({ action: 'login2', ticket: T5, code: '00000' + i }); if (r.s === 401) codes401++; }
    r = await e.auth({ action: 'login2', ticket: T5, code: BK2[0] });
    ok('まちがいは通算5回まで（直前の1回＋4回）。そのあとは正しいコードでも 429（15分）', codes401 === 4 && r.s === 429, [codes401, r.s]);
    r = await new Jar().auth({ action: 'admin2fa_off', name: 'ahoyoung' }, KEY);
    ok('管理キーなら、運営アカウントの2段階を外せる', r.s === 200 && r.d.was === true, r);
    ok('外すと、運営のログインは全部切れる', !(await a.me()) && !(await b.me()));
    r = await a.auth({ action: 'login', name: 'ahoyoung', pass: PA });
    ok('外したあとは、パスワードだけで入れる（止めも解ける）', r.s === 200 && r.d.ok === true);
    r = await a.req('/api/auth?users=1');
    ok('ただし、設定し直すまで運営の操作はできない', r.s === 403);
    r = await a.auth({ action: '2fa_start', pass: PA });
    const SB = r.d.secret;
    // 新しい秘密のキーなので、同じ時刻の番号でも別のコード
    r = await a.auth({ action: '2fa_enable', code: code(SB, 0) });
    ok('設定し直せる', r.s === 200 && r.d.backup.length === 10);
    r = await a.req('/api/auth?users=1');
    ok('設定し直したら、また運営の操作ができる', r.s === 200);

    // ---- 9. 退会・パスワード変更 ----
    r = await a.auth({ action: 'passwd', old: PA, new: PA + 'x' });
    ok('パスワード変更は今までどおり・この端末の2段階の印は残る', r.s === 200 && (await a.me()).mfa === true);
    r = await u1.auth({ action: 'delete', pass: P1 });
    ok('退会は今までどおり', r.s === 200 && !(await u1.me()));
  } catch (ex) { ng++; console.log('× 例外', ex); }
  finally { srv.kill(); try { fs.unlinkSync(KEYFILE); } catch (_) {} }
  console.log(`\n合計 ${pass + ng} 項目：○ ${pass} ／ × ${ng}`);
  process.exit(ng ? 1 : 0);
})();
