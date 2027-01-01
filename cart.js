/* ===== CHARAMARL 共有カート (localStorageベース) =====
   使い方:
     <link rel="stylesheet" href="cart.css">  (パス階層に応じて ../ を付ける)
     <script src="cart.js"></script>
     ヘッダーに <span data-cart-mount></span> を置く（カゴボタンが自動で入る）
     商品側: CHARAMARL_CART.add(char, color, name, colorName, price)
*/
(function(){
  const KEY = 'charamarl_cart';
  // ===== 期間限定の企画 =====
  // 期間の外では何も出ない（帯もカートの案内も）。終わったら自動で消えるので、消し忘れがない。
  // クーポンは Stripe のプロモーションコード。決済画面の入力欄にお客さんが入れる（最低額と期限は Stripe 側で効く）。
  // URLに ?bf=1 を付けると、期間の外でも表示を確かめられる。
  const CAMPAIGN = {
    from: Date.parse('2026-11-27T00:00:00+09:00'), to: Date.parse('2026-12-01T00:00:00+09:00'),
    name: 'BLACK FRIDAY', span: '11/27（金）〜11/30（月）', code: 'BLACK500', min: 3000, off: 500,
    note: '11/30の締め切りぶんは、12月中旬ごろのお届けです'
  };
  const campaignOn = () => { const n = Date.now(); return (n >= CAMPAIGN.from && n < CAMPAIGN.to) || /[?&]bf=1(&|$)/.test(location.search); };
  const yen = n => '¥' + n.toLocaleString();
  const PROD_BASE = 'https://charamarl.com';
  const img = (char,color) => `/img/colors_nobg/${char}_${color}.png`;          // サムネ(ルート相対)
  const imgAbs = (char,color) => `${PROD_BASE}/img/colors_nobg/${char}_${color}.png`; // 決済用(公開HTTPS)

  function get(){ try { return JSON.parse(localStorage.getItem(KEY)||'[]'); } catch(e){ return []; } }
  // お年玉くじのクーポン（2027年1月31日まで）。¥300引きはどの商品にも、当たりはキャンバスアートが入っているときだけ、決済に渡す
  const OTY_NG = 'お年玉クーポンを自動で使えませんでした（使用済み・期限切れなど）。\n割引なしの金額で進みますか？\n\n番号は、次の画面の「プロモーションコードを追加」に手で入れることもできます。';
  function otyCoupon(cart){
    try{
      if(Date.now() >= Date.UTC(2027,0,31,15)) return null;
      const r = JSON.parse(localStorage.getItem('cm_otoshidama')||'null');
      if(!r || !r.code) return null;
      if(r.result === 'win' && !cart.some(i => /^(cv_.+_canvas|dino_canvas_.+)$/.test(i.id))) return null;
      return r.code;
    }catch(e){ return null; }
  }
  function save(c){ localStorage.setItem(KEY, JSON.stringify(c)); render(); }

  // --- カゴボタンを mount に設置 ---
  const mount = document.querySelector('[data-cart-mount]');
  if (mount) {
    mount.innerHTML = '<button class="cart-btn" id="cartBtn" aria-label="カート">🛍<span class="cart-count empty" id="cartCount">0</span></button>';
  }

  // --- ドロワーを body に注入 ---
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="cart-overlay" id="cartOverlay"></div>
    <aside class="cart-drawer" id="cartDrawer" aria-label="カート">
      <div class="cart-head"><h3>🛍 カート</h3><button class="cart-close" id="cartClose" aria-label="閉じる">×</button></div>
      <div class="cart-items" id="cartItems"></div>
      <div class="cart-foot" id="cartFoot" style="display:none;">
        <div class="cart-campaign" id="cartCampaign" hidden></div>
        <div class="cart-total"><span class="lbl">合計</span><span class="amt" id="cartTotal">¥0</span></div>
        <button class="cart-checkout" id="cartCheckout">まとめて購入する →</button>
      </div>
    </aside>`;
  document.body.appendChild(wrap);

  const itemsEl = document.getElementById('cartItems');
  const countEl = () => document.getElementById('cartCount');
  const drawer = document.getElementById('cartDrawer');
  const overlay = document.getElementById('cartOverlay');

  function render(){
    const cart = get();
    const count = cart.reduce((s,i)=>s+i.qty,0);
    const cc = countEl();
    if (cc) { cc.textContent = count; cc.classList.toggle('empty', count===0); }
    const foot = document.getElementById('cartFoot');
    if (cart.length===0){
      itemsEl.innerHTML = '<div class="cart-empty">カートは空です。<br>キャラクターを選んで追加してください。</div>';
      foot.style.display='none'; return;
    }
    foot.style.display='block';
    const total = cart.reduce((s,i)=>s+i.price*i.qty,0);
    document.getElementById('cartTotal').textContent = '¥'+total.toLocaleString();
    const cp = document.getElementById('cartCampaign');
    if (cp) {
      cp.hidden = !campaignOn();
      if (!cp.hidden) cp.innerHTML = total >= CAMPAIGN.min
        ? `🖤 <b>${CAMPAIGN.name}</b>　次の決済画面の「コードを追加」に <b class="code">${CAMPAIGN.code}</b> を入れると <b>${yen(CAMPAIGN.off)}引き</b>（11/30まで）`
        : `🖤 <b>${CAMPAIGN.name}</b>　あと <b>${yen(CAMPAIGN.min - total)}</b> で ${yen(CAMPAIGN.off)}引き（コード <b class="code">${CAMPAIGN.code}</b>・11/30まで）`;
    }
    itemsEl.innerHTML = cart.map(i=>`
      <div class="cart-item">
        <img src="${i.img || img(i.char,i.color)}" alt="${i.name}">
        <div class="cart-item-info">
          <div class="cart-item-name">${(i.name+" "+(i.kind===undefined?"アクキー":i.kind)).trim()}</div>
          <div class="cart-item-color">${i.colorName}</div>
          <div class="cart-item-price">¥${i.price.toLocaleString()}</div>
        </div>
        <div class="cart-qty">
          <button data-dec="${i.id}">−</button><span>${i.qty}</span><button data-inc="${i.id}">＋</button>
        </div>
        <button class="cart-remove" data-rm="${i.id}">削除</button>
      </div>`).join('');
  }

  itemsEl.addEventListener('click', e=>{
    const t=e.target, cart=get();
    if(t.dataset.inc){ const it=cart.find(i=>i.id===t.dataset.inc); if(it){it.qty++; save(cart);} }
    else if(t.dataset.dec){ let it=cart.find(i=>i.id===t.dataset.dec); if(it){it.qty--; save(it.qty<=0?cart.filter(i=>i.id!==it.id):cart);} }
    else if(t.dataset.rm){ save(cart.filter(i=>i.id!==t.dataset.rm)); }
  });

  function openCart(){ render(); drawer.classList.add('open'); overlay.classList.add('open'); document.body.style.overflow='hidden'; }
  function closeCart(){ drawer.classList.remove('open'); overlay.classList.remove('open'); document.body.style.overflow=''; }
  const cb=document.getElementById('cartBtn'); if(cb) cb.addEventListener('click', openCart);
  document.getElementById('cartClose').addEventListener('click', closeCart);
  overlay.addEventListener('click', closeCart);

  document.getElementById('cartCheckout').addEventListener('click', async ()=>{
    const cart=get(); if(cart.length===0) return;
    const btn=document.getElementById('cartCheckout'); btn.textContent='処理中...'; btn.disabled=true;
    try{ cart.forEach(function(i){ fetch('/api/react',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:i.char+'_buy',type:'like',op:'add'})}); }); }catch(e){}
    var _val = cart.reduce(function(a,i){return a+(i.price||1500)*(i.qty||1);},0);
    var _items = cart.map(function(i){return {item_id:i.char+'_keyring',item_name:i.name,character_id:i.char,price:i.price,quantity:i.qty};});
    if(window.cmEvent)cmEvent('begin_checkout',{currency:'JPY',checkout_type:'cart',value:_val,items:_items});
    // 決済完了ページ(success.html)で purchase に金額と商品を載せるため、遷移前に控えておく
    try{ localStorage.setItem('cm_pending', JSON.stringify({value:_val, items:_items, type:'cart', ts:Date.now()})); }catch(e){}
    const _cp=otyCoupon(cart);
    try{
      const res=await fetch('/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ items: cart.map(i=>({ id:i.id, name:`${i.name} ${i.kind===undefined?'アクリルキーホルダー':i.kind} ${i.colorName}`.replace(/\s+/g,' ').trim(), price:i.price, quantity:i.qty, images:[i.img ? PROD_BASE+i.img : imgAbs(i.char,i.color)] })), coupon:_cp })});
      const data=await res.json();
      if(data.url && _cp && !data.coupon_applied && !confirm(OTY_NG)){ btn.textContent='まとめて購入する →'; btn.disabled=false; return; }
      if(data.url){ window.location.href=data.url; }
      else { alert('エラー: '+(data.error||'不明')); btn.textContent='まとめて購入する →'; btn.disabled=false; }
    }catch(e){ alert('通信エラー'); btn.textContent='まとめて購入する →'; btn.disabled=false; }
  });

  // 公開API
  window.CHARAMARL_CART = {
    // kind: 商品種別の表示名。未指定なら従来どおりアクキー扱い（ピンズ等はここに渡す）
    add(char, color, name, colorName, price, imgPath, kind){
      const cart=get(); const id=char+'_'+color;
      const ex=cart.find(i=>i.id===id);
      if(ex) ex.qty++; else { const it={ id, char, color, name, colorName, price:price||1500, qty:1, img:imgPath||null }; if(kind!==undefined) it.kind=kind; cart.push(it); }
      save(cart);
      // 計測(全経路をここに集約: 商品ページ / トップのモーダル 両方)
      try{ fetch('/api/react',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:char+'_cart',type:'like',op:'add'})}); }catch(e){}
      if(window.cmEvent)cmEvent('add_to_cart',{item_id:char+'_'+(kind===undefined?'keyring':'item'),item_name:((name||char)+' '+(kind===undefined?'アクリルキーホルダー':kind)).trim(),
        character_id:char,price:price||1500,quantity:1,currency:'JPY'});
    },
    open: openCart
  };

  // ページに <div data-campaign-strip></div> があれば、期間中だけ帯を出す
  const strip = document.querySelector('[data-campaign-strip]');
  if (strip && campaignOn()) {
    strip.innerHTML = `<div class="campaign-strip"><span class="cs-t">🖤 ${CAMPAIGN.name}　<small>${CAMPAIGN.span}</small></span>`
      + `<span class="cs-b">合計${yen(CAMPAIGN.min)}以上で<b>${yen(CAMPAIGN.off)}引き</b>。決済画面の「コードを追加」に <b class="code">${CAMPAIGN.code}</b> を入れてください</span>`
      + `<span class="cs-n">${CAMPAIGN.note}</span></div>`;
    strip.hidden = false;
    if (window.cmEvent) cmEvent('view_campaign', { campaign: 'bf2026' });
  }

  render(); // 初期バッジ
})();
