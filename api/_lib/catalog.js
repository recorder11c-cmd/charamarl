// 決済に使う値段表（サーバー側だけで使う）。
// 決済画面の品名と単価は、ここから作る。ブラウザから送られた品名・値段は使わない。
//
// id はカートの id と同じ形（<商品>_<種類>）。
//   アクキー          sue_red / mony_blue / kagechiyo_ac_kimi
//   パーカー          kagechiyo_hoodie_m
//   キャンバス        cv_<key>_canvas（characters/canvas.json の key）/ dino_canvas_<ご当地>
//   ピンズ            pins_<絵柄> / pins_set_<絵柄>-<絵柄>-<絵柄>-<絵柄>
//
// 商品や値段を変えたら、ページとここの両方を直す（tools/check_public.py が食い違いを見つける）。
// キャンバスの絵は characters/canvas.json を読むので、絵を足すだけなら、ここは直さなくてよい。

const MAX_QTY = 20;    // 1行あたりの数量の上限
const MAX_LINES = 30;  // 1回の決済に入れられる行の上限

const PRICE_KEYRING = 1500;
const PRICE_KAGECHIYO_AC = 1200;
const PRICE_HOODIE = 14800;
const PRICE_CANVAS = 3300;
const PRICE_PIN = 1800;
const PRICE_PIN_SET = 4400;
const PIN_SET_SIZE = 4;

const MTO = '（受注生産）';

const table = new Map();
const put = (id, name, price, extra) => {
  if (table.has(id)) throw new Error('duplicate id ' + id);
  table.set(id, Object.assign({ name, price }, extra || {}));
};

// --- アクリルキーホルダー（色を選ぶもの。いま売っている色だけ） ---
[['sue', 'SUE', 'red', 'BLAZE RED'],
 ['putti', 'PUTTI', 'yellow', 'SUNNY YELLOW'],
 ['mossun', 'MOSSUN', 'blue', 'GALAXY BLUE'],
 ['gmc', 'レコマル', 'red', 'BLAZE RED'],
].forEach(([c, n, k, color]) => put(`${c}_${k}`, `${n} アクリルキーホルダー ${color}`, PRICE_KEYRING));

// --- アクリルキーホルダー（1種だけのもの） ---
[['ufoo', 'う〜ほ〜', 'white'],
 ['dogooooo', 'dogooooo', 'pink'],
 ['inkumo', 'インクモ', 'mono'],
 ['danna', 'だんな', 'blue'],
 ['blockma', 'ぶろっくま', 'blue'],
 ['mony', 'モニィ', 'blue'],
 ['yurucrazy', 'ユルクレイジー', 'blue'],
].forEach(([c, n, k]) => put(`${c}_${k}`, `${n} アクリルキーホルダー`, PRICE_KEYRING));

// --- メカニャン アクリルキーホルダー ---
[['kagechiyo', 'カゲチヨ'], ['muchiko', 'ムチコ'], ['kimi', 'キミ'], ['promu', 'プロム'], ['shigure', 'シグレ'],
].forEach(([k, n]) => put(`kagechiyo_ac_${k}`, `メカニャン アクリルキーホルダー ${n}`, PRICE_KAGECHIYO_AC));

// --- パーカー ---
put('kagechiyo_hoodie_m', 'メカニャンパーカー(M)', PRICE_HOODIE);

// --- キャンバス：旅する恐竜スーさん（在庫が無いときは、品名の末尾に「（受注生産）」が付く） ---
[['kyoto', '京都'], ['osaka', '大阪'], ['nara', '奈良'], ['hyogo', '兵庫'], ['shiga', '滋賀'],
 ['wakayama', '和歌山'], ['kagoshima', '鹿児島'],
].forEach(([k, n]) => put(`dino_canvas_${k}`, `旅する恐竜スーさん キャンバスアート ${n}`, PRICE_CANVAS, { mto: true }));

// --- キャンバス：作家の絵 ---
require('../../characters/canvas.json').forEach(w =>
  put(`cv_${w.key}_canvas`, `${w.title} キャンバスアート ${w.artist}（${w.no}・受注生産）`, PRICE_CANVAS));

// --- ピンズ（丸25mm） ---
const PINS = new Map([
  ['sue', 'スー'], ['mossun', 'モッスン'], ['putti', 'プッチィ'], ['yurucrazy', 'ユルクレイジー'],
  ['danna', 'だんな'], ['inkumo', 'インクモ'], ['mony', 'モニィ'],
  ['kg_kagechiyo', 'カゲチヨ'], ['kg_kimi', 'キミ'], ['kg_shigure', 'シグレ'], ['kg_promu', 'プロム'], ['kg_muchiko', 'ムチコ'],
]);
PINS.forEach((n, k) => put(`pins_${k}`, `${n} ピンズ（丸25mm）`, PRICE_PIN));

// id から品名と単価を引く。知らない id は null。
function lookup(id) {
  if (typeof id !== 'string' || !id || id.length > 120) return null;
  const hit = table.get(id);
  if (hit) return hit;
  if (id.startsWith('pins_set_')) {
    const keys = id.slice('pins_set_'.length).split('-');
    if (keys.length !== PIN_SET_SIZE || new Set(keys).size !== PIN_SET_SIZE) return null;
    if (!keys.every(k => PINS.has(k))) return null;
    return { name: `ピンズ ${PIN_SET_SIZE}個セット（${keys.map(k => PINS.get(k)).join('・')}）`, price: PRICE_PIN_SET };
  }
  return null;
}

// 決済画面に出す絵。自サイトの画像だけ通す（それ以外は、絵なしにする）。
const IMG_OK = /^https:\/\/charamarl\.com\/img\/[A-Za-z0-9_\-./]+\.(?:png|jpe?g|webp)$/;
const image = v => (typeof v === 'string' && v.length <= 300 && IMG_OK.test(v) && !v.includes('..')) ? v : null;

const E_OLD = 'ページが古くなっています。読み込み直して、もう一度お試しください。';
const E_ITEM = 'いま販売していない商品か、値段が変わった商品が入っています。お手数ですが、カートから削除して入れ直してください。';
const E_QTY = `数量は、1つの商品につき1〜${MAX_QTY}個でお願いします。`;
const E_EMPTY = '商品が入っていません。';
const E_LINES = '一度に購入できる商品の種類が多すぎます。分けてご注文ください。';

// リクエストの items を、Stripe の line_items にする。
// 返り値: { line_items } か { error }（error のときは 400 で返す）
function buildLineItems(items) {
  if (!Array.isArray(items) || items.length === 0) return { error: E_EMPTY };
  if (items.length > MAX_LINES) return { error: E_LINES };
  const line_items = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return { error: E_OLD };
    if (it.id === undefined || it.id === null) return { error: E_OLD };
    const p = lookup(it.id);
    if (!p) return { error: E_ITEM };
    // 値段が送られてきたら、表と同じときだけ通す（ページに出ていた値段と、請求する値段を食い違わせない）
    if (it.price !== undefined && it.price !== null && it.price !== p.price) return { error: E_ITEM };
    const q = it.quantity;
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > MAX_QTY) return { error: E_QTY };
    const name = p.name + (p.mto && typeof it.name === 'string' && it.name.endsWith(MTO) ? MTO : '');
    const img = Array.isArray(it.images) ? image(it.images[0]) : null;
    line_items.push({
      price_data: {
        currency: 'jpy',
        product_data: { name, images: img ? [img] : [] },
        unit_amount: p.price,
      },
      quantity: q,
    });
  }
  return { line_items };
}

// 値段の一覧（ページとの食い違いを調べる道具が読む）
function priceList() {
  const ids = {};
  table.forEach((v, k) => { ids[k] = v.price; });
  return { ids, pin: PRICE_PIN, pinSet: PRICE_PIN_SET, pinSetSize: PIN_SET_SIZE, pins: [...PINS.keys()], canvas: PRICE_CANVAS };
}

module.exports = { lookup, buildLineItems, priceList, MAX_QTY, MAX_LINES };
