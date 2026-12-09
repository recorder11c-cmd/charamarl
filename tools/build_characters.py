#!/usr/bin/env python3
"""
CHARAMARL 商品ページ ビルダー
================================
characters/characters.json を編集して実行すると、各キャラの
characters/<id>.html を自動生成します。

使い方:
  python3 tools/build_characters.py

設定できる項目（characters.json の各キャラ）:
  id           : ファイル名/画像名のキー（例 sue）。画像は img/colors_nobg/<id>_<色>.png
  name         : 商品名（表示名）
  creator      : by の後ろ（作者名）
  tags         : タグ配列（DinoRenny / アクキー / 50mm など）
  desc         : 詳細文（<br>で改行可）
  productLabel : 下部バーの商品名（例 "SUE アクリルキーホルダー 50mm"）
  price        : 価格（数値）
  colortap     : COLOR TAP のURL

※ 画像は recolor_character.py（dinorenny-colortapリポジトリ）で6色生成し、
   img/colors_nobg/ に置く前提。
"""
import json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

TEMPLATE = r"""<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>@@NAME@@ — CHARAMARL</title>
<style>
  :root {
    --bg:#0e0e14; --surface:#1a1a26; --card:#1f1f2e;
    --accent:#f5c842; --accent2:#a259ff; --text:#f0f0f0; --muted:#777; --radius:18px;
  }
  *{margin:0;padding:0;box-sizing:border-box;}
  body{background:var(--bg);color:var(--text);font-family:'Helvetica Neue',Arial,sans-serif;}
  header{display:flex;align-items:center;justify-content:space-between;padding:20px 32px;border-bottom:1px solid rgba(255,255,255,.08);position:sticky;top:0;background:rgba(14,14,20,.92);backdrop-filter:blur(12px);z-index:100;}
  .logo{font-size:22px;font-weight:900;letter-spacing:.1em;background:linear-gradient(90deg,var(--accent),var(--accent2));-webkit-background-clip:text;-webkit-text-fill-color:transparent;background-clip:text;text-decoration:none;}
  .back{color:var(--muted);text-decoration:none;font-size:13px;letter-spacing:.06em;}
  .back:hover{color:var(--text);}
  .char-hero{display:grid;grid-template-columns:1fr 1fr;gap:48px;max-width:1000px;margin:0 auto;padding:60px 32px 40px;align-items:center;}
  @media(max-width:640px){.char-hero{grid-template-columns:1fr;padding:32px 20px 24px;}}
  .char-visual{border-radius:24px;aspect-ratio:1;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,.4);transition:box-shadow .4s;}
  .char-visual img{width:88%;height:88%;object-fit:contain;}
  .char-info .tag-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px;}
  .tag{background:rgba(255,255,255,.07);color:var(--muted);font-size:11px;padding:4px 12px;border-radius:12px;letter-spacing:.04em;}
  .char-info h1{font-size:clamp(40px,8vw,64px);font-weight:900;letter-spacing:.04em;margin-bottom:8px;}
  .char-creator{color:var(--muted);font-size:13px;letter-spacing:.08em;margin-bottom:20px;}
  .char-desc{color:var(--muted);font-size:14px;line-height:1.8;margin-bottom:16px;}
  .selected-color-label{display:inline-block;background:rgba(245,200,66,.15);border:1px solid rgba(245,200,66,.4);color:var(--accent);font-size:13px;font-weight:700;padding:6px 16px;border-radius:20px;letter-spacing:.08em;margin-bottom:24px;min-width:160px;text-align:center;transition:all .3s;}
  section{max-width:1000px;margin:0 auto;padding:0 32px 60px;}
  .section-title{font-size:13px;font-weight:700;letter-spacing:.14em;color:var(--accent);text-transform:uppercase;margin-bottom:8px;}
  .section-heading{font-size:clamp(20px,4vw,28px);font-weight:900;margin-bottom:24px;}
  .color-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px;}
  .color-card{background:var(--card);border-radius:var(--radius);padding:14px;border:2px solid transparent;cursor:pointer;transition:transform .2s,border-color .3s;text-align:center;}
  .color-card:hover{transform:translateY(-3px);}
  .color-card.selected{border-color:var(--accent);}
  .color-preview{width:100%;aspect-ratio:1;border-radius:12px;margin-bottom:10px;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#fff;}
  .color-preview img{width:92%;height:92%;object-fit:contain;}
  .color-name{font-size:12px;font-weight:700;letter-spacing:.04em;margin-bottom:4px;}
  .color-price{font-size:13px;font-weight:900;color:var(--accent);}
  .buy-bar{position:fixed;bottom:0;left:0;right:0;background:rgba(14,14,20,.96);backdrop-filter:blur(16px);border-top:1px solid rgba(255,255,255,.1);padding:16px 32px;display:flex;align-items:center;justify-content:space-between;gap:16px;z-index:200;}
  .buy-bar-info{font-size:13px;color:var(--muted);}
  .buy-bar-info strong{color:var(--text);font-size:16px;display:block;}
  .buy-btn{background:var(--accent);color:#111;border:none;border-radius:32px;padding:14px 40px;font-size:15px;font-weight:900;cursor:pointer;letter-spacing:.06em;transition:opacity .2s;white-space:nowrap;}
  .buy-btn:disabled{background:#333;color:var(--muted);cursor:default;}
  .buy-btn:not(:disabled):hover{opacity:.85;}
  @media(max-width:560px){
    .buy-bar{flex-direction:column;align-items:stretch;gap:10px;padding:12px 14px;}
    .buy-bar-info{text-align:center;}
    .buy-bar > div{display:flex;gap:8px;}
    .buy-bar #addCartBtn,.buy-bar .buy-btn{flex:1;padding:13px 8px !important;}
  }
  footer{border-top:1px solid rgba(255,255,255,.08);padding:32px;text-align:center;color:var(--muted);font-size:12px;margin-bottom:120px;}
</style>
<link rel="stylesheet" href="../cart.css">
</head>
<body>
<header>
  <a class="logo" href="../index.html">CHARAMARL</a>
  <div style="display:flex; align-items:center; gap:18px;">
    <a class="back" href="../index.html">← キャラクター一覧</a>
    <span data-cart-mount></span>
  </div>
</header>
<div class="char-hero">
  <div class="char-visual" id="charVisual">
    <img src="@@IMG_DIR@@/@@ID@@_red.png" alt="@@NAME@@" id="charImg">
  </div>
  <div class="char-info">
    <div class="tag-row">@@TAGS@@</div>
    <h1>@@NAME@@</h1>
    <div class="char-creator">by @@CREATOR@@</div>
    <p class="char-desc">@@DESC@@</p>
    <div class="selected-color-label" id="selectedLabel">BLAZE RED</div>
    <div><a href="@@COLORTAP@@" target="_blank" style="display:inline-flex;align-items:center;gap:8px;background:rgba(162,89,255,.12);border:1px solid rgba(162,89,255,.4);color:var(--accent2);font-weight:800;font-size:13px;padding:10px 20px;border-radius:24px;text-decoration:none;">🎨 COLOR TAP で遊ぶ</a></div>
  </div>
</div>
<section>
  <div class="section-title">COLOR SELECT</div>
  <div class="section-heading">カラーを選ぶ</div>
  <div class="color-grid" id="colorGrid"></div>
</section>
<footer>© 2026 CHARAMARL / DinoRenny. All rights reserved.</footer>
<div class="buy-bar">
  <div class="buy-bar-info">
    <strong id="barName">BLAZE RED</strong>
    @@PRODUCT_LABEL@@
  </div>
  <div style="display:flex; gap:10px; align-items:center;">
    <button id="addCartBtn" style="background:#fff; border:2px solid var(--accent); color:var(--accent); border-radius:32px; padding:13px 22px; font-size:14px; font-weight:900; cursor:pointer; white-space:nowrap;">🛍 カートに追加</button>
    <button class="buy-btn" id="buyBtn" onclick="checkout()">今すぐ購入 →</button>
  </div>
</div>
<script>
const CHAR_ID = "@@ID@@", CHAR_NAME = "@@NAME@@", PRICE = @@PRICE@@;
const IMG_DIR = "@@IMG_DIR@@";    // 表示用(相対)  実物=../img/products / イラスト=../img/colors_nobg
const IMG_ROOT = "@@IMG_ROOT@@";  // カート/決済用(ルート相対)
const colors = [{"key":"red","name":"BLAZE RED","accent":"#ff2a2a"},{"key":"yellow","name":"SUNNY YELLOW","accent":"#f5b500"},{"key":"green","name":"SLIME GREEN","accent":"#19c819"},{"key":"cyan","name":"ICE CYAN","accent":"#00c8dc"},{"key":"blue","name":"GALAXY BLUE","accent":"#2a55ff"},{"key":"pink","name":"NEON PINK","accent":"#e633c8"}];
let selected = colors[0];
const grid = document.getElementById('colorGrid');
const yen = n => '¥'+n.toLocaleString();
colors.forEach((c, i) => {
  const card = document.createElement('div');
  card.className = 'color-card' + (i===0?' selected':'');
  card.innerHTML = `
    <div class="color-preview"><img src="${IMG_DIR}/${CHAR_ID}_${c.key}.png" alt="${c.name}"></div>
    <div class="color-name" style="color:${c.accent}">${c.name}</div>
    <div class="color-price">${yen(PRICE)}</div>`;
  card.addEventListener('click', () => {
    document.querySelectorAll('.color-card').forEach(x => x.classList.remove('selected'));
    card.classList.add('selected');
    selected = colors[i];
    document.getElementById('charImg').src = `${IMG_DIR}/${CHAR_ID}_${c.key}.png`;
    document.getElementById('selectedLabel').textContent = c.name;
    document.getElementById('barName').textContent = c.name;
  });
  grid.appendChild(card);
});
async function checkout() {
  if (!selected) return;
  const btn = document.getElementById('buyBtn');
  btn.textContent = '処理中...'; btn.disabled = true;
  try {
    const res = await fetch('/api/checkout', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ items: [{ id:CHAR_ID+'_'+selected.key, name:`${CHAR_NAME} アクリルキーホルダー ${selected.name}`, price:PRICE, quantity:1, images:[`https://charamarl.vercel.app${IMG_ROOT}/${CHAR_ID}_${selected.key}.png`] }] }),
    });
    const data = await res.json();
    if (data.url) { window.location.href = data.url; }
    else { alert('エラー: '+(data.error||'不明')); btn.textContent='今すぐ購入 →'; btn.disabled=false; }
  } catch(e) { alert('通信エラー'); btn.textContent='今すぐ購入 →'; btn.disabled=false; }
}
document.getElementById('addCartBtn').addEventListener('click', function(){
  window.CHARAMARL_CART.add(CHAR_ID, selected.key, CHAR_NAME, selected.name, PRICE, `${IMG_ROOT}/${CHAR_ID}_${selected.key}.png`);
  const o=this.textContent; this.textContent='✓ 追加しました'; setTimeout(()=>this.textContent=o, 1200);
});
</script>
<script src="../cart.js"></script>
</body>
</html>
"""


def build():
    cfg = json.load(open(os.path.join(ROOT, "characters", "characters.json"), encoding="utf-8"))
    for ch in cfg["characters"]:
        tags = "".join(f'<span class="tag">{t}</span>' for t in ch["tags"])
        # photos:true で実物写真(img/products)、未指定でイラスト(img/colors_nobg)
        photos = ch.get("photos", False)
        img_dir = "../img/products" if photos else "../img/colors_nobg"
        img_root = "/img/products" if photos else "/img/colors_nobg"
        html = (TEMPLATE
                .replace("@@ID@@", ch["id"])
                .replace("@@NAME@@", ch["name"])
                .replace("@@CREATOR@@", ch["creator"])
                .replace("@@DESC@@", ch["desc"])
                .replace("@@TAGS@@", tags)
                .replace("@@PRODUCT_LABEL@@", ch["productLabel"])
                .replace("@@COLORTAP@@", ch["colortap"])
                .replace("@@IMG_DIR@@", img_dir)
                .replace("@@IMG_ROOT@@", img_root)
                .replace("@@PRICE@@", str(ch["price"])))
        out = os.path.join(ROOT, "characters", ch["id"] + ".html")
        with open(out, "w", encoding="utf-8") as f:
            f.write(html)
        print("generated:", os.path.relpath(out, ROOT))
    print("done")


if __name__ == "__main__":
    build()
