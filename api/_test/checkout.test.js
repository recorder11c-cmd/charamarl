// api/checkout.js の単体テスト。偽の stripe で呼ぶので、外には何も送らない。
//   node --test api/_test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// --- 偽の stripe（本物の代わりに読み込ませる） ---
const calls = { sessions: [], promo: [] };
let promoResult = { data: [] };
let failWithPromo = false;
const fakeStripe = {
  promotionCodes: { list: async (q) => { calls.promo.push(q); return promoResult; } },
  checkout: { sessions: { create: async (p) => {
    calls.sessions.push(p);
    if (p.discounts && failWithPromo) throw new Error('promo not applicable');
    return { url: 'https://checkout.example/session' };
  } } },
};
require.cache[require.resolve('stripe')] = {
  id: require.resolve('stripe'), filename: require.resolve('stripe'), loaded: true,
  exports: () => fakeStripe,
};
global.fetch = async () => { throw new Error('テストから外へ通信してはいけない'); };

const handler = require('../checkout.js');
const catalog = require('../_lib/catalog.js');

async function post(body, method = 'POST') {
  calls.sessions.length = 0; calls.promo.length = 0;
  const out = { status: null, body: null };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  await handler({ method, headers: { origin: 'https://charamarl.com' }, body }, res);
  return out;
}
const lines = () => calls.sessions[calls.sessions.length - 1].line_items;
const IMG = 'https://charamarl.com/img/products_t/sue_red.png';

test('POST 以外は 405', async () => {
  const r = await post({ items: [{ id: 'sue_red', quantity: 1 }] }, 'GET');
  assert.equal(r.status, 405);
  assert.equal(calls.sessions.length, 0);
});

test('正しい値段 → 通る（今すぐ購入の形）', async () => {
  const r = await post({ items: [{ id: 'sue_red', name: 'SUE アクリルキーホルダー BLAZE RED', price: 1500, quantity: 1, images: [IMG] }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.url, 'https://checkout.example/session');
  assert.deepEqual(lines(), [{
    price_data: { currency: 'jpy', product_data: { name: 'SUE アクリルキーホルダー BLAZE RED', images: [IMG] }, unit_amount: 1500 },
    quantity: 1,
  }]);
});

test('正しい値段 → 通る（カートの形・複数行）', async () => {
  const r = await post({ items: [
    { id: 'mony_blue', name: 'モニィ アクリルキーホルダー ORIGINAL', price: 1500, quantity: 2, images: ['https://charamarl.com/img/products_t/mony.png'] },
    { id: 'pins_set_danna-kg_kimi-mony-sue', name: 'ピンズ 4個セット スー・モニィ・だんな・キミ', price: 4400, quantity: 1, images: ['https://charamarl.com/img/pins/sue.png'] },
    { id: 'cv_inkz_nakayoshi_canvas', name: '仲良し キャンバスアート', price: 3300, quantity: 1, images: ['https://charamarl.com/img/canvas/a/inkz_nakayoshi.jpg'] },
    { id: 'kagechiyo_hoodie_m', name: 'メカニャンパーカー M', price: 14800, quantity: 1, images: ['https://charamarl.com/img/products_t/kagechiyo_hoodie_flat.jpg'] },
    { id: 'kagechiyo_ac_kimi', name: 'メカニャン アクリルキーホルダー キミ', price: 1200, quantity: 3, images: [] },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual(lines().map(l => [l.price_data.unit_amount, l.quantity]), [[1500, 2], [4400, 1], [3300, 1], [14800, 1], [1200, 3]]);
  assert.equal(lines()[1].price_data.product_data.name, 'ピンズ 4個セット（だんな・キミ・モニィ・スー）');
  assert.equal(lines()[2].price_data.product_data.name, "仲良し キャンバスアート Ink'z Monster（CV01・受注生産）");
});

test('値段を書き換えた → 400（決済画面は作らない）', async () => {
  for (const price of [1, 0, -1500, 1499, 1500.5, '1500', 15000]) {
    const r = await post({ items: [{ id: 'sue_red', name: 'SUE', price, quantity: 1 }] });
    assert.equal(r.status, 400, 'price=' + JSON.stringify(price));
    assert.ok(r.body.error);
    assert.equal(calls.sessions.length, 0);
  }
  // 高い商品に、安い商品の値段を付ける
  const r = await post({ items: [{ id: 'kagechiyo_hoodie_m', price: 1500, quantity: 1 }] });
  assert.equal(r.status, 400);
  // 1行でも違えば、全体を通さない
  const r2 = await post({ items: [{ id: 'sue_red', price: 1500, quantity: 1 }, { id: 'mony_blue', price: 1, quantity: 1 }] });
  assert.equal(r2.status, 400);
  assert.equal(calls.sessions.length, 0);
});

test('値段を送らなくても、表の値段になる', async () => {
  const r = await post({ items: [{ id: 'kagechiyo_hoodie_m', quantity: 1 }] });
  assert.equal(r.status, 200);
  assert.equal(lines()[0].price_data.unit_amount, 14800);
});

test('知らない id・id なし → 400', async () => {
  for (const id of ['nope', 'sue_green', 'sue', 'pins_nobody', 'cv_nope_canvas', '__proto__', 'constructor', 'toString', '', 123, {}, ['sue_red'], 'x'.repeat(500)]) {
    const r = await post({ items: [{ id, price: 1500, quantity: 1 }] });
    assert.equal(r.status, 400, 'id=' + JSON.stringify(id));
    assert.equal(calls.sessions.length, 0);
  }
  // id を送らない古い形
  const r = await post({ items: [{ name: 'SUE アクリルキーホルダー BLAZE RED', price: 1, quantity: 1 }] });
  assert.equal(r.status, 400);
  assert.equal(calls.sessions.length, 0);
});

test('品名は表から作る（送られた品名は使わない）', async () => {
  const r = await post({ items: [{ id: 'sue_red', name: 'メカニャンパーカー(M)', price: 1500, quantity: 1 }] });
  assert.equal(r.status, 200);
  assert.equal(lines()[0].price_data.product_data.name, 'SUE アクリルキーホルダー BLAZE RED');
});

test('数量は 1〜上限の整数だけ', async () => {
  for (const quantity of [0, -1, 1.5, '2', null, undefined, NaN, Infinity, catalog.MAX_QTY + 1, 1e9]) {
    const r = await post({ items: [{ id: 'sue_red', price: 1500, quantity }] });
    assert.equal(r.status, 400, 'quantity=' + String(quantity));
    assert.equal(calls.sessions.length, 0);
  }
  const r = await post({ items: [{ id: 'sue_red', price: 1500, quantity: catalog.MAX_QTY }] });
  assert.equal(r.status, 200);
  assert.equal(lines()[0].quantity, catalog.MAX_QTY);
});

test('items が空・配列でない・多すぎる → 400', async () => {
  for (const body of [undefined, null, 'x', {}, { items: [] }, { items: 'sue_red' }, { items: [null] }, { items: ['sue_red'] },
    { items: Array.from({ length: catalog.MAX_LINES + 1 }, () => ({ id: 'sue_red', quantity: 1 })) }]) {
    const r = await post(body);
    assert.equal(r.status, 400, String(JSON.stringify(body)).slice(0, 60));
    assert.equal(calls.sessions.length, 0);
  }
});

test('ピンズのセットは、知っている絵柄ちょうど4つ（重複なし）', async () => {
  const ok = await post({ items: [{ id: 'pins_set_sue-mossun-putti-danna', price: 4400, quantity: 1 }] });
  assert.equal(ok.status, 200);
  assert.equal(lines()[0].price_data.unit_amount, 4400);
  for (const id of ['pins_set_sue-mossun-putti', 'pins_set_sue-sue-putti-danna', 'pins_set_sue-mossun-putti-nobody',
    'pins_set_sue-mossun-putti-danna-mony', 'pins_set_', 'pins_set_---']) {
    const r = await post({ items: [{ id, price: 4400, quantity: 1 }] });
    assert.equal(r.status, 400, id);
  }
  // セットを単品の値段で買おうとする
  const r = await post({ items: [{ id: 'pins_set_sue-mossun-putti-danna', price: 1800, quantity: 1 }] });
  assert.equal(r.status, 400);
});

test('恐竜キャンバスの「（受注生産）」は品名に残る。値段は同じ', async () => {
  const r = await post({ items: [
    { id: 'dino_canvas_osaka', name: '旅する恐竜スーさん キャンバスアート 大阪（受注生産）', price: 3300, quantity: 1 },
    { id: 'dino_canvas_kyoto', name: '旅する恐竜スーさん キャンバスアート 京都', price: 3300, quantity: 1 },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual(lines().map(l => l.price_data.product_data.name),
    ['旅する恐竜スーさん キャンバスアート 大阪（受注生産）', '旅する恐竜スーさん キャンバスアート 京都']);
});

test('絵は自サイトの画像だけ通す', async () => {
  for (const bad of ['https://evil.example/x.png', 'http://charamarl.com/img/a.png', 'https://charamarl.com/img/../api/x.png',
    'https://charamarl.com.evil.example/img/a.png', 'javascript:alert(1)', 42, null]) {
    const r = await post({ items: [{ id: 'sue_red', price: 1500, quantity: 1, images: [bad] }] });
    assert.equal(r.status, 200);
    assert.deepEqual(lines()[0].price_data.product_data.images, [], String(bad));
  }
});

test('クーポンなし → プロモーションコードを引かない・手入力欄つき', async () => {
  const r = await post({ items: [{ id: 'pins_sue', price: 1800, quantity: 1 }], coupon: null });
  assert.equal(r.status, 200);
  assert.equal(r.body.coupon_applied, false);
  assert.equal(calls.promo.length, 0);
  assert.equal(calls.sessions[0].allow_promotion_codes, true);
  assert.equal(calls.sessions[0].discounts, undefined);
  // 形の違うコードも引かない
  const r2 = await post({ items: [{ id: 'pins_sue', price: 1800, quantity: 1 }], coupon: 'BLACK500' });
  assert.equal(r2.status, 200);
  assert.equal(calls.promo.length, 0);
});

test('ゾロ目クーポンの扱いは今のまま（偽の stripe で確かめる）', async () => {
  const items = [{ id: 'pins_set_sue-mossun-putti-danna', price: 4400, quantity: 1 }];
  // 見つかった → 自動適用
  promoResult = { data: [{ id: 'promo_fake', expires_at: null }] };
  let r = await post({ items, coupon: 'ZOROAB12' });
  assert.equal(r.status, 200);
  assert.equal(r.body.coupon_applied, true);
  assert.deepEqual(calls.promo, [{ code: 'ZOROAB12', active: true, limit: 1 }]);
  assert.deepEqual(calls.sessions[0].discounts, [{ promotion_code: 'promo_fake' }]);
  assert.equal(calls.sessions[0].allow_promotion_codes, undefined);
  assert.equal(calls.sessions[0].line_items[0].price_data.unit_amount, 4400);
  // 適用できなかった → 手入力欄つきで作り直す
  failWithPromo = true;
  r = await post({ items, coupon: 'QUADAB12' });
  assert.equal(r.status, 200);
  assert.equal(r.body.coupon_applied, false);
  assert.equal(calls.sessions.length, 2);
  assert.equal(calls.sessions[1].allow_promotion_codes, true);
  failWithPromo = false;
  // 見つからない → 手入力欄つき
  promoResult = { data: [] };
  r = await post({ items, coupon: 'ZOROAB12' });
  assert.equal(r.status, 200);
  assert.equal(r.body.coupon_applied, false);
  assert.equal(calls.sessions[0].allow_promotion_codes, true);
  // クーポンがあっても、値段の書き換えは通さない
  promoResult = { data: [{ id: 'promo_fake', expires_at: null }] };
  r = await post({ items: [{ id: 'pins_set_sue-mossun-putti-danna', price: 1, quantity: 1 }], coupon: 'ZOROAB12' });
  assert.equal(r.status, 400);
  assert.equal(calls.promo.length, 0);
  assert.equal(calls.sessions.length, 0);
  promoResult = { data: [] };
});

// ---------- ページが送るものが、値段表で通るか ----------
// ページの値段・種類と、サーバー側の値段表が食い違うと、その商品は買えなくなる。

const pageConst = (html, name) => { const m = html.match(new RegExp('\\b' + name + ' = (\\d+)')); assert.ok(m, name); return Number(m[1]); };

test('各ページの「今すぐ購入」と「カートに追加」が送る id と値段が、表で通る', async () => {
  const sent = [];   // [ページ, id, ページの値段]
  // 色を選ぶアクキー（主役の色だけ売っている）
  for (const [f, hero] of [['sue', 'red'], ['putti', 'yellow'], ['mossun', 'blue'], ['gmc', 'red']]) {
    const s = read(`characters/${f}.html`);
    assert.match(s, new RegExp(`const HERO_COLOR = \\{[^}]*\\b${f}:"${hero}"`));
    sent.push([f, `${f}_${hero}`, pageConst(s, 'PRICE')]);
  }
  // 1種だけのアクキー（カートに入れるときの符号を、ページから読む）
  for (const f of ['ufoo', 'dogooooo', 'inkumo', 'danna', 'blockma', 'mony', 'yurucrazy']) {
    const s = read(`characters/${f}.html`);
    const k = s.match(/CHARAMARL_CART\.add\(CHAR_ID, '([a-z]+)'/)[1];
    assert.ok(s.includes(`id:CHAR_ID+'_${k}'`), f + ' 今すぐ購入の id');
    sent.push([f, `${f}_${k}`, pageConst(s, 'PRICE')]);
  }
  // 種類を選ぶもの（ページの colors の key を全部）
  for (const [f, id] of [['kagechiyo-acrylic', 'kagechiyo_ac'], ['dino-canvas', 'dino_canvas']]) {
    const s = read(`characters/${f}.html`);
    assert.ok(s.includes(`const CHAR_ID = "${id}"`));
    const block = s.slice(s.indexOf('const colors = ['), s.indexOf('];', s.indexOf('const colors = [')));
    const keys = [...block.matchAll(/\{\s*"?key"?\s*:\s*"([a-z_]+)"/g)].map(m => m[1]);
    assert.ok(keys.length >= 5, f);
    for (const k of keys) sent.push([f, `${id}_${k}`, pageConst(s, 'PRICE')]);
  }
  // パーカー
  {
    const s = read('characters/kagechiyo-hoodie.html');
    const size = s.match(/const SIZE = "([A-Z]+)"/)[1];
    sent.push(['kagechiyo-hoodie', `kagechiyo_hoodie_${size.toLowerCase()}`, pageConst(s, 'PRICE')]);
  }
  // ピンズ（単品とセット）
  {
    const s = read('characters/pins.html');
    const block = s.slice(s.indexOf('const DESIGNS = ['), s.indexOf('const PRICE_SINGLE'));
    const keys = [...block.matchAll(/\{ key:'([a-z_]+)'/g)].map(m => m[1]);
    assert.deepEqual(keys.slice().sort(), catalog.priceList().pins.slice().sort());
    assert.equal(pageConst(s, 'SET_SIZE'), catalog.priceList().pinSetSize);
    for (const k of keys) sent.push(['pins', `pins_${k}`, pageConst(s, 'PRICE_SINGLE')]);
    for (let i = 0; i + 4 <= keys.length; i++) sent.push(['pins', 'pins_set_' + keys.slice(i, i + 4).sort().join('-'), pageConst(s, 'PRICE_SET')]);
  }
  // キャンバス（全員ぶんの売り場に並ぶ絵を全部）
  {
    const s = read('characters/canvas.html');
    const price = pageConst(s, 'PRICE');
    const works = JSON.parse(s.match(/const WORKS = (\[.*\]);\n/)[1]);
    assert.ok(works.length > 30);
    for (const w of works) sent.push(['canvas', w.d ? `dino_canvas_${w.d.k}` : `cv_${w.key}_canvas`, price]);
    for (const f of fs.readdirSync(path.join(ROOT, 'characters')).filter(f => /^canvas-.*\.html$/.test(f))) {
      const p = read('characters/' + f);
      for (const w of JSON.parse(p.match(/const WORKS = (\[.*\]);\n/)[1])) sent.push([f, `cv_${w.key}_canvas`, pageConst(p, 'PRICE')]);
    }
  }
  // トップのモーダル
  {
    const s = read('index.html');
    const price = Number(s.match(/const PRICE=(\d+), HERO=\{sue:'red',putti:'yellow',mossun:'blue'\}/)[1]);
    for (const id of ['sue_red', 'putti_yellow', 'mossun_blue']) sent.push(['index', id, price]);
  }
  assert.ok(sent.length > 100);
  for (const [page, id, price] of sent) {
    const p = catalog.lookup(id);
    assert.ok(p, `${page}: ${id} が値段表にない`);
    assert.equal(p.price, price, `${page}: ${id} の値段がページと違う`);
    const r = await post({ items: [{ id, name: 'x', price, quantity: 1 }] });
    assert.equal(r.status, 200, `${page}: ${id}`);
  }
});

test('checkout を呼ぶページは、どれも id を送っている', () => {
  const walk = d => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? (/^(node_modules|\.git|\.claude|api|img)$/.test(e.name) ? [] : walk(path.join(d, e.name)))
      : (/\.(html|js)$/.test(e.name) ? [path.join(d, e.name)] : []));
  let n = 0;
  for (const f of walk('.')) {
    const s = read(f);
    let i = -1;
    while ((i = s.indexOf("fetch('/api/checkout'", i + 1)) >= 0) {
      n++;
      assert.match(s.slice(i, i + 700), /\bid:\s*[A-Za-z'i]/, f + ' が id を送っていない');
    }
  }
  assert.ok(n >= 30, 'checkout を呼ぶ場所が ' + n + ' か所しか見つからない');
});

test('js/products.js の値段と、値段表が同じ', () => {
  const s = read('js/products.js');
  const rows = [...s.matchAll(/\{ id:\s*["']([a-z0-9_]+)["'],[^\n]*?price:\s*(\d+)/g)].map(m => [m[1], Number(m[2])]);
  assert.ok(rows.length > 50);
  const ids = Object.entries(catalog.priceList().ids);
  for (const [pid, price] of rows) {
    const key = pid.startsWith('pin_') ? [pid.replace(/^pin_/, 'pins_')]
      : pid.startsWith('cv_') ? [pid + '_canvas']
      : ids.filter(([k]) => k.startsWith(pid + '_')).map(([k]) => k);
    assert.ok(key.length, pid + ' が値段表にない');
    for (const k of key) assert.equal(catalog.lookup(k) && catalog.lookup(k).price, price, pid + ' → ' + k);
  }
});

test('お年玉くじの番号：¥300引きはどの注文にも、当たりはキャンバスが入っている注文のときだけ自動で当てる', async () => {
  const key = require('../../characters/canvas.json')[0].key;
  const canvas = { id: 'cv_' + key + '_canvas', price: 3300, quantity: 1 };
  promoResult = { data: [{ id: 'promo_oty', expires_at: null }] };
  for (const code of ['FUKUAB12CD34', 'OTOSHIDAMA300']) {
    // キャンバス1点 → 当たる
    let r = await post({ items: [canvas], coupon: code });
    assert.equal(r.body.coupon_applied, true, code);
    assert.deepEqual(calls.sessions[0].discounts, [{ promotion_code: 'promo_oty' }]);
    assert.equal(calls.sessions[0].line_items[0].price_data.unit_amount, 3300);
    // スーさんのキャンバス・ほかの商品と一緒 → 当たる
    r = await post({ items: [{ id: 'dino_canvas_kyoto', price: 3300, quantity: 1 }, { id: 'pins_sue', price: 1800, quantity: 1 }], coupon: code });
    assert.equal(r.body.coupon_applied, true, code);
    // キャンバスが入っていない → ¥300引きは当たる。当たりの番号は当てない（番号を探しにも行かない）
    for (const items of [[{ id: 'pins_set_sue-mossun-putti-danna', price: 4400, quantity: 1 }], [{ id: 'sue_red', price: 1500, quantity: 1 }]]) {
      r = await post({ items, coupon: code });
      if (code === 'OTOSHIDAMA300') {
        assert.equal(r.body.coupon_applied, true, code);
        assert.deepEqual(calls.sessions[0].discounts, [{ promotion_code: 'promo_oty' }]);
      } else {
        assert.equal(r.body.coupon_applied, false, code);
        assert.equal(calls.promo.length, 0);
        assert.equal(calls.sessions[0].allow_promotion_codes, true);
      }
    }
  }
  // 形のちがう番号は当てない
  for (const code of ['FUKUAB12', 'FUKUab12cd34', 'OTOSHIDAMA3000', 'FUKUAB12CD34 ']) {
    const r = await post({ items: [canvas], coupon: code });
    assert.equal(r.body.coupon_applied, false, code);
    assert.equal(calls.promo.length, 0);
  }
  promoResult = { data: [] };
});
