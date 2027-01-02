// ログイン名の変更（auth.js adminrename）・表示名で引く活動場所（out.js ?a=）・つながったURLの拒否（artist.js）の単体テスト。
// 偽の保存先（メモリの中）で動かすので、外には何も送らない。  node --test api/_test/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.KV_REST_API_URL = 'https://kv.invalid';
process.env.KV_REST_API_TOKEN = 't';
process.env.APPLY_KEY = 'test-admin-key';

// --- 偽の Redis（使っている命令だけ） ---
let S;                                   // key → 文字列 / Map（ハッシュ）/ Set / 配列（リスト）
const reset = () => { S = new Map(); };
const glob = p => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
function run(cmd) {
  const [op, k, ...a] = cmd.map(String);
  switch (op) {
    case 'GET': return typeof S.get(k) === 'string' ? S.get(k) : null;
    case 'SET': S.set(k, a[0]); return 'OK';
    case 'MGET': return [k, ...a].map(x => (typeof S.get(x) === 'string' ? S.get(x) : null));
    case 'DEL': { let n = 0; for (const x of [k, ...a]) if (S.delete(x)) n++; return n; }
    case 'EXISTS': return S.has(k) ? 1 : 0;
    case 'INCR': { const n = (Number(S.get(k)) || 0) + 1; S.set(k, String(n)); return n; }
    case 'EXPIRE': return 1;
    case 'HSET': { const h = S.get(k) instanceof Map ? S.get(k) : new Map(); for (let i = 0; i < a.length; i += 2) h.set(a[i], a[i + 1]); S.set(k, h); return a.length / 2; }
    case 'HGET': return S.get(k) instanceof Map && S.get(k).has(a[0]) ? S.get(k).get(a[0]) : null;
    case 'HMGET': return a.map(f => (S.get(k) instanceof Map && S.get(k).has(f) ? S.get(k).get(f) : null));
    case 'HGETALL': return S.get(k) instanceof Map ? [...S.get(k)].flat() : [];
    case 'HDEL': { const h = S.get(k); let n = 0; if (h instanceof Map) for (const f of a) if (h.delete(f)) n++; return n; }
    case 'SADD': { const s = S.get(k) instanceof Set ? S.get(k) : new Set(); a.forEach(x => s.add(x)); S.set(k, s); return a.length; }
    case 'SREM': { const s = S.get(k); if (s instanceof Set) a.forEach(x => s.delete(x)); return 1; }
    case 'SMEMBERS': return S.get(k) instanceof Set ? [...S.get(k)] : [];
    case 'LRANGE': return Array.isArray(S.get(k)) ? S.get(k).slice() : [];
    case 'LPUSH': { const l = Array.isArray(S.get(k)) ? S.get(k) : []; l.unshift(...a); S.set(k, l); return l.length; }
    case 'LTRIM': return 'OK';
    case 'SCAN': { const m = glob(a[a.indexOf('MATCH') + 1]); return ['0', [...S.keys()].filter(x => m.test(x))]; }
    default: throw new Error('偽の Redis に無い命令: ' + op);
  }
}
global.fetch = async (url, opt) => {
  if (!String(url).startsWith('https://kv.invalid')) throw new Error('テストから外へ通信してはいけない: ' + url);
  return { ok: true, json: async () => ({ result: run(JSON.parse(opt.body)) }) };
};

const auth = require('../auth.js');
const out = require('../out.js');
const artist = require('../artist.js');
// 画像の置き場（@vercel/blob）は手元に入っていないことがある。テストでは使わないので、偽物を渡す
const Module = require('module');
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@vercel/blob') return { put: async () => { throw new Error('テストから外へ送ってはいけない'); }, del: async () => {} };
  return realLoad.call(this, request, ...rest);
};
const gallery = require('../gallery.js');

async function call(handler, req) {
  const r = { status: null, body: null, location: null, headers: {} };
  const res = { status(c) { r.status = c; return this; }, json(b) { r.body = b; return this; }, setHeader(k, v) { r.headers[k] = v; }, redirect(c, u) { r.status = c; r.location = u; return this; }, end() { return this; } };
  await handler(Object.assign({ method: 'POST', headers: {}, query: {}, url: '/api/x' }, req), res);
  return r;
}
const admin = { 'x-admin-key': 'test-admin-key', 'x-real-ip': '10.0.0.1' };
const post = (body, headers) => call(auth, { body, headers: headers || admin });
const cookieOf = r => /cm_sess=([a-f0-9]{48})/.exec(String(r.headers['Set-Cookie']))[1];

async function seed() {
  reset();
  const r = await post({ action: 'register', name: '赤猫かるま', pass: 'password-123' }, { 'x-real-ip': '10.0.0.2' });
  assert.equal(r.status, 200);
  S.set('user:赤猫かるま:col', JSON.stringify({ likes: ['g1'], saves: [] }));
  S.set('artist:赤猫かるま', JSON.stringify({ home: 'https://dannaphoto.example/', homeLabel: '', confirmed: 5 }));
  S.set('seller:赤猫かるま', 'enc:xxxx'); S.set('seller:index', new Set(['赤猫かるま', 'other']));
  S.set('out:artist:赤猫かるま', '12'); S.set('out:home:赤猫かるま', '3');
  S.set('gal:ids', ['gaaaaaaaaaaaa', 'gbbbbbbbbbbbb']);
  S.set('gal:gaaaaaaaaaaaa', JSON.stringify({ id: 'gaaaaaaaaaaaa', artist: 'だんな🦆📷', artistKey: '赤猫かるま', status: 'approved', link: 'https://x.example/' }));
  S.set('gal:gbbbbbbbbbbbb', JSON.stringify({ id: 'gbbbbbbbbbbbb', artist: 'ほかの人', artistKey: 'other', status: 'approved' }));
  return cookieOf(r);
}

test('adminrename：管理キーが無ければ断る', async () => {
  await seed();
  const r = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな' }, { 'x-real-ip': '10.0.0.3' });
  assert.equal(r.status, 403);
  assert.ok(S.has('user:赤猫かるま') && !S.has('user:だんな'));
});

test('adminrename：dry は数えるだけで、何も変えない', async () => {
  await seed();
  const before = JSON.stringify([...S.keys()].sort());
  const r = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな', dry: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.plan, { from: '赤猫かるま', to: 'だんな', name: 'だんな', works: 1, col: true, artist: true, seller: true, outArtist: 12, outHome: 3, twoFactor: false });
  assert.equal(JSON.stringify([...S.keys()].filter(k => !k.startsWith('audit')).sort()), JSON.stringify(JSON.parse(before).filter(k => !k.startsWith('audit'))));
  assert.equal(JSON.parse(S.get('gal:gaaaaaaaaaaaa')).artistKey, '赤猫かるま');
});

test('adminrename：全部が新しい名前へ移り、今までのパスワードで入れる', async () => {
  const token = await seed();
  const hash = S.get('user:赤猫かるま').get('hash');
  const r = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな' });
  assert.equal(r.status, 200);
  for (const k of ['user:赤猫かるま', 'user:赤猫かるま:col', 'artist:赤猫かるま', 'seller:赤猫かるま', 'out:artist:赤猫かるま', 'out:home:赤猫かるま', 'usess:赤猫かるま', 'sess:' + token]) assert.ok(!S.has(k), k + ' が残っている');
  const u = S.get('user:だんな');
  assert.equal(u.get('name'), 'だんな'); assert.equal(u.get('hash'), hash); assert.equal(u.get('renamedFrom'), '赤猫かるま');
  assert.equal(JSON.parse(S.get('user:だんな:col')).likes[0], 'g1');
  assert.equal(JSON.parse(S.get('artist:だんな')).confirmed, 5);
  assert.equal(S.get('seller:だんな'), 'enc:xxxx');
  assert.deepEqual([...S.get('seller:index')].sort(), ['other', 'だんな'].sort());
  assert.equal(S.get('out:artist:だんな'), '12'); assert.equal(S.get('out:home:だんな'), '3');
  assert.equal(JSON.parse(S.get('gal:gaaaaaaaaaaaa')).artistKey, 'だんな');
  assert.equal(JSON.parse(S.get('gal:gaaaaaaaaaaaa')).artist, 'だんな🦆📷');       // 表示名は変えない
  assert.equal(JSON.parse(S.get('gal:gbbbbbbbbbbbb')).artistKey, 'other');            // ほかの人の作品は触らない
  const oldLogin = await post({ action: 'login', name: '赤猫かるま', pass: 'password-123' }, { 'x-real-ip': '10.0.0.4' });
  assert.notEqual(oldLogin.status, 200);
  const newLogin = await post({ action: 'login', name: 'だんな', pass: 'password-123' }, { 'x-real-ip': '10.0.0.4' });
  assert.equal(newLogin.status, 200); assert.equal(newLogin.body.name, 'だんな');
});

test('adminrename：使われている名前・運営の名前・無いアカウント・だめな名前は断る', async () => {
  await seed();
  await post({ action: 'register', name: 'taken', pass: 'password-123' }, { 'x-real-ip': '10.0.0.5' });
  assert.equal((await post({ action: 'adminrename', name: '赤猫かるま', to: 'Taken' })).status, 409);
  assert.equal((await post({ action: 'adminrename', name: '赤猫かるま', to: 'ahoyoung' })).status, 403);
  assert.equal((await post({ action: 'adminrename', name: 'ahoyoung', to: 'だんな' })).status, 403);
  assert.equal((await post({ action: 'adminrename', name: 'いない人', to: 'だんな' })).status, 404);
  assert.equal((await post({ action: 'adminrename', name: '赤猫かるま', to: 'だ' })).status, 400);
  assert.equal((await post({ action: 'adminrename', name: '赤猫かるま', to: 'だ ん な' })).status, 400);
  S.set('artist:だんな', '{}');                                                      // 新しい名前の側に、活動場所の登録だけがあるとき
  assert.equal((await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな' })).status, 409);
  assert.ok(S.has('user:赤猫かるま'));
});

test('adminrename：新しい名前が空のアカウントで使われている → 様子を返す。overEmpty で、消してから付け替える', async () => {
  await seed();
  const reg = await post({ action: 'register', name: 'だんな', pass: 'another-pass-9' }, { 'x-real-ip': '10.0.0.6' });   // 本人が先に新規登録した
  const tok2 = cookieOf(reg);
  S.set('user:だんな:col', JSON.stringify({ likes: ['g1', 'g2'], saves: ['g3'] }));
  const d1 = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな', dry: true });
  assert.equal(d1.status, 409);
  assert.equal(d1.body.canOverEmpty, true);
  assert.equal(d1.body.target.name, 'だんな'); assert.equal(d1.body.target.likes, 2); assert.equal(d1.body.target.saves, 1); assert.equal(d1.body.target.works, 0);
  assert.ok(d1.body.target.created > 0);
  assert.ok(!JSON.stringify(d1.body).includes('hash') && !JSON.stringify(d1.body).includes('salt'));
  assert.equal((await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな' })).status, 409);              // overEmpty なしでは断る
  const d2 = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな', dry: true, overEmpty: true });
  assert.equal(d2.status, 200); assert.equal(d2.body.plan.replaces.likes, 2);
  assert.ok(S.has('user:赤猫かるま') && S.has('sess:' + tok2));                                                      // dry では何も変えない
  const r = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな', overEmpty: true });
  assert.equal(r.status, 200);
  assert.ok(!S.has('user:赤猫かるま') && !S.has('sess:' + tok2));                                                    // 空のアカウントのログインも切れる
  assert.deepEqual(JSON.parse(S.get('user:だんな:col')), { likes: ['g1', 'g2'], saves: ['g3'] });                    // ♥と保存は足し合わせ
  assert.equal(JSON.parse(S.get('gal:gaaaaaaaaaaaa')).artistKey, 'だんな');
  assert.equal(S.get('user:だんな').get('renamedFrom'), '赤猫かるま');
  assert.equal((await post({ action: 'login', name: 'だんな', pass: 'password-123' }, { 'x-real-ip': '10.0.0.7' })).status, 200);      // 今までのパスワードで入れる
  assert.notEqual((await post({ action: 'login', name: 'だんな', pass: 'another-pass-9' }, { 'x-real-ip': '10.0.0.8' })).status, 200); // 新規登録のときのパスワードでは入れない
});

test('adminrename：使われている名前が空でなければ、overEmpty を付けても断る', async () => {
  for (const make of [
    () => S.set('artist:だんな', '{"home":"https://x.example/"}'),
    () => S.set('seller:だんな', 'enc:y'),
    () => S.get('user:だんな').set('totp', 'SECRET'),
    () => { S.get('gal:ids').push('gcccccccccccc'); S.set('gal:gcccccccccccc', JSON.stringify({ id: 'gcccccccccccc', artist: 'だんな', artistKey: 'だんな', status: 'pending' })); },
  ]) {
    await seed();
    await post({ action: 'register', name: 'だんな', pass: 'another-pass-9' }, { 'x-real-ip': '10.0.0.6' });
    make();
    const r = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな', overEmpty: true });
    assert.equal(r.status, 409); assert.equal(r.body.canOverEmpty, false);
    assert.ok(S.has('user:赤猫かるま') && S.get('user:だんな').get('renamedFrom') === undefined);
    assert.equal(JSON.parse(S.get('gal:gaaaaaaaaaaaa')).artistKey, '赤猫かるま');
  }
});

test('adminrename：2段階認証の設定も一緒に移る', async () => {
  await seed();
  S.get('user:赤猫かるま').set('totp', 'SECRET').set('bk', '["h1"]').set('bkSalt', 's').set('totpStep', '9');
  const r = await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな' });
  assert.equal(r.body.plan.twoFactor, true);
  const u = S.get('user:だんな');
  assert.equal(u.get('totp'), 'SECRET'); assert.equal(u.get('bk'), '["h1"]'); assert.equal(u.get('totpStep'), '9');
});

test('out ?a=：表示名で来ても、持ち主の活動場所へ行く（数は持ち主の側）', async () => {
  await seed();
  const ua = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' };
  const r = await call(out, { method: 'GET', query: { a: 'だんな🦆📷', c: '1' }, headers: ua, url: '/api/out' });   // c=1＝ページの上で押された印
  assert.equal(r.status, 302);
  assert.ok(r.location.startsWith('https://dannaphoto.example/'), r.location);
  assert.equal(S.get('out:home:赤猫かるま'), '4'); assert.equal(S.get('out:artist:赤猫かるま'), '13');
  assert.ok(!S.has('out:home:だんな🦆📷'));
  const r2 = await call(out, { method: 'GET', query: { a: '赤猫かるま', c: '1' }, headers: ua, url: '/api/out' });   // ログイン名で来たときは今までどおり
  assert.ok(r2.location.startsWith('https://dannaphoto.example/'));
  assert.equal(S.get('out:home:赤猫かるま'), '5');
  const r3 = await call(out, { method: 'GET', query: { a: 'だれでもない' }, headers: ua, url: '/api/out' });   // 登録の無い名前はトップへ
  assert.equal(r3.location, 'https://charamarl.com/');
  const r4 = await call(out, { method: 'GET', query: { a: 'ほかの人' }, headers: ua, url: '/api/out' });       // 持ち主に活動場所が無ければトップへ
  assert.equal(r4.location, 'https://charamarl.com/');
  S.set('artist:赤猫かるま', JSON.stringify({ home: 'https://old.examplehttps://dannaphoto.example/' }));          // つながった URL には送らない（数えない）
  for (const n of ['だんな🦆📷', '赤猫かるま']) {
    const r5 = await call(out, { method: 'GET', query: { a: n, c: '1' }, headers: ua, url: '/api/out' });
    assert.equal(r5.location, 'https://charamarl.com/');
  }
  assert.equal(S.get('out:home:赤猫かるま'), '5');
});

test('gallery ?who=：ログイン名から、公開中の作品の表示名を引く（前のログイン名でも）', async () => {
  await seed();
  const who = async n => (await call(gallery, { method: 'GET', query: { who: n }, url: '/api/gallery' })).body.names;
  assert.deepEqual(await who('赤猫かるま'), ['だんな🦆📷']);
  assert.deepEqual(await who('だんな🦆📷'), []);                       // 表示名は、ログイン名ではない
  assert.deepEqual(await who('いない人'), []);
  S.get('gal:ids').push('gdddddddddddd', 'geeeeeeeeeeee');               // 登録待ち・予約公開の作品の表示名は返さない
  S.set('gal:gdddddddddddd', JSON.stringify({ id: 'gdddddddddddd', artist: 'まだ出ていない名前', artistKey: 'other2', status: 'pending' }));
  S.set('gal:geeeeeeeeeeee', JSON.stringify({ id: 'geeeeeeeeeeee', artist: '予約の名前', artistKey: 'other3', status: 'approved', publishAt: Date.now() + 86400000 }));
  assert.deepEqual(await who('other2'), []);
  assert.deepEqual(await who('other3'), []);
  await post({ action: 'adminrename', name: '赤猫かるま', to: 'だんな' });
  assert.deepEqual(await who('だんな'), ['だんな🦆📷']);
  assert.deepEqual(await who('赤猫かるま'), ['だんな🦆📷']);           // 前の名前のリンクも、同じ作家ページへ
  assert.equal(S.get('renamed:赤猫かるま'), 'だんな');
});

test('artist adminset：URL が2つつながったものは受け付けない', async () => {
  await seed();
  const set = home => call(artist, { body: { action: 'adminset', artistKey: '赤猫かるま', home }, headers: admin, url: '/api/artist' });
  assert.equal((await set('https://akanekocalma.pages.devhttps://dannaphoto.pages.dev/')).status, 400);
  assert.equal(JSON.parse(S.get('artist:赤猫かるま')).home, 'https://dannaphoto.example/');
  assert.equal((await set('https://dannaphoto.pages.dev/')).status, 200);
  assert.equal(JSON.parse(S.get('artist:赤猫かるま')).home, 'https://dannaphoto.pages.dev/');
  assert.equal((await set('https://lit.link/x?to=https://example.com/')).status, 200);                      // ? より後ろの URL は通す
  assert.equal((await set('https://web.archive.org/web/2024/https://example.com/')).status, 200);           // 「/」を挟むものは通す
});
