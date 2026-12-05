// 累計いいねが節目に届いたときのお知らせ
// 使い方: いいねの送信結果に milestone が入っていたら cmLike1000.hit(milestone, {title, artist, img})
(function(){
  var KEY='cm_like1000';
  var X_ID='charamarl';
  var SHARE_URL='https://charamarl.com/?utm_source=x&utm_medium=social&utm_campaign=like1000&utm_content=share';
  function load(){try{return JSON.parse(localStorage.getItem(KEY)||'null');}catch(e){return null;}}
  function save(v){try{localStorage.setItem(KEY,JSON.stringify(v));}catch(e){}}
  function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
  function two(n){return (n<10?'0':'')+n;}
  function when(ts){var d=new Date(ts);return d.getFullYear()+'.'+two(d.getMonth()+1)+'.'+two(d.getDate())+' '+two(d.getHours())+':'+two(d.getMinutes());}
  function num(n){return Number(n).toLocaleString('en-US');}

  var styled=false;
  function style(){
    if(styled)return;styled=true;
    var s=document.createElement('style');
    s.textContent=[
      '.lk-ov{position:fixed;inset:0;z-index:900;background:rgba(17,17,17,.72);display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:18px 14px 76px;-webkit-overflow-scrolling:touch;}',
      '.lk-in{width:100%;max-width:380px;margin:auto;font-family:inherit;}',
      '.lk-card{background:#fff;border-radius:26px;padding:22px 20px 20px;text-align:center;border:4px solid #FF8A00;box-shadow:0 14px 40px rgba(0,0,0,.35);}',
      '.lk-logo{font-size:15px;font-weight:900;letter-spacing:.06em;}',
      '.lk-logo .a{color:#FF8A00;}.lk-logo .b{color:#A855F7;}',
      '.lk-big{font-size:64px;line-height:1;font-weight:900;color:#E0355B;margin-top:10px;letter-spacing:-.02em;}',
      '.lk-sub{font-size:20px;font-weight:900;color:#111;margin-top:4px;}',
      '.lk-img{width:132px;height:132px;object-fit:cover;border-radius:18px;margin:14px auto 0;display:block;background:#f3f0f7;}',
      '.lk-ttl{font-size:14px;font-weight:900;color:#111;margin-top:8px;line-height:1.4;word-break:break-word;}',
      '.lk-who{font-size:12px;font-weight:800;color:#A855F7;margin-top:2px;line-height:1.4;word-break:break-word;}',
      '.lk-msg{font-size:16px;font-weight:900;color:#111;line-height:1.6;margin-top:14px;}',
      '.lk-gift{font-size:14px;font-weight:800;color:#111;line-height:1.7;margin-top:10px;background:#FFF4E5;border-radius:14px;padding:10px 12px;}',
      '.lk-meta{font-size:11px;color:#777;margin-top:12px;line-height:1.5;word-break:break-all;}',
      '.lk-how{background:#fff;border-radius:20px;padding:16px 14px;margin-top:12px;font-size:13px;line-height:1.75;color:#222;}',
      '.lk-how b{display:block;font-size:13px;font-weight:900;color:#A855F7;margin-bottom:4px;}',
      '.lk-how ol{margin:0;padding-left:1.3em;}',
      '.lk-how .nt{font-size:11px;letter-spacing:-.01em;color:#666;margin-top:8px;line-height:1.7;}',
      '.lk-btn{display:block;width:100%;border:none;cursor:pointer;font-family:inherit;font-size:15px;font-weight:900;border-radius:999px;padding:14px 16px;margin-top:12px;text-align:center;text-decoration:none;box-sizing:border-box;}',
      '.lk-x{background:#111;color:#fff;}',
      '.lk-cv{background:#FF8A00;color:#fff;}',
      '.lk-code{background:#fff;color:#111;border:2px solid #ddd;font-size:13px;}',
      '.lk-codebox{background:#fff;border-radius:14px;padding:12px 14px;margin-top:8px;font-size:12px;line-height:1.7;color:#333;text-align:center;}',
      '.lk-codebox strong{display:block;font-size:22px;letter-spacing:.14em;color:#111;font-family:ui-monospace,Menlo,monospace;}',
      '.lk-close{background:none;color:#fff;font-size:13px;font-weight:800;margin-top:6px;}',
      '.lk-chip{position:fixed;left:12px;bottom:14px;z-index:480;border:none;cursor:pointer;font-family:inherit;font-size:12px;font-weight:900;color:#fff;background:#E0355B;border-radius:999px;padding:10px 14px;box-shadow:0 6px 18px rgba(0,0,0,.25);}'
    ].join('');
    document.head.appendChild(s);
  }

  function chip(){
    if(document.getElementById('lkChip'))return;
    style();
    var b=el('button','lk-chip','🎉 1,000いいね のお知らせ');
    b.id='lkChip';b.type='button';
    b.addEventListener('click',open);
    document.body.appendChild(b);
  }

  function open(){
    var r=load(); if(!r)return;
    style();
    var old=document.getElementById('lkOv'); if(old)old.remove();
    var goal=r.goal||1000, exact=!(r.n>goal);
    var ov=el('div','lk-ov'); ov.id='lkOv';
    var box=el('div','lk-in');

    var card=el('div','lk-card');
    var logo=el('div','lk-logo');
    logo.appendChild(el('span','a','CHARA'));logo.appendChild(el('span','b','MARL'));logo.appendChild(document.createTextNode(' 🎪'));
    card.appendChild(logo);
    card.appendChild(el('div','lk-big','♥ '+num(goal)));
    card.appendChild(el('div','lk-sub','いいね、ありがとう！'));
    if(r.img){var im=el('img','lk-img');im.src=r.img;im.alt='';card.appendChild(im);}
    if(r.title)card.appendChild(el('div','lk-ttl','「'+r.title+'」'));
    if(r.artist)card.appendChild(el('div','lk-who',r.artist));
    card.appendChild(el('div','lk-msg',exact
      ? 'あなたの♥が、CHARAMARLの\n'+num(goal)+'個目のいいねでした。'
      : 'あなたの♥で、CHARAMARLの\nいいねが'+num(goal)+'を超えました。'));
    card.lastChild.style.whiteSpace='pre-line';
    card.appendChild(el('div','lk-gift','お礼に、お好きなキャンバスアートを\n1点プレゼントします 🎁'));
    card.lastChild.style.whiteSpace='pre-line';
    card.appendChild(el('div','lk-meta',when(r.ts)));
    box.appendChild(card);

    var how=el('div','lk-how');
    how.appendChild(el('b',null,'受け取り方'));
    var ol=el('ol');
    ol.appendChild(el('li',null,'この画面をスクショして、#CHARAMARL を付けて X に投稿（下のボタンからの投稿でもOK）'));
    ol.appendChild(el('li',null,'公式X（@'+X_ID+'）からご連絡します'));
    ol.appendChild(el('li',null,'お好きなキャンバスアートを1点、お届けします'));
    how.appendChild(ol);
    how.appendChild(el('div','nt','・投稿は、この画面が出てから7日以内にお願いします\n・7日を過ぎた場合、プレゼントは無しになります\n・キャンバスアートは、売り場にあるものからお選びください\n・お届けは日本国内です。送料はいただきません\n・とじても、画面左下の 🎉 からまた開けます'));
    how.lastChild.style.whiteSpace='pre-line';
    box.appendChild(how);

    var x=el('a','lk-btn lk-x','𝕏 に投稿する');
    var text='CHARAMARLの'+num(goal)+(exact?'個目のいいねになりました':'いいねの節目に当たりました')+'🎪\nお礼に、キャンバスアートを1点プレゼントしてもらえるそうです！\n#CHARAMARL @'+X_ID;
    x.href='https://twitter.com/intent/tweet?text='+encodeURIComponent(text)+'&url='+encodeURIComponent(SHARE_URL);
    x.target='_blank';x.rel='noopener';
    x.addEventListener('click',function(){if(window.cmEvent)cmEvent('like1000_share',{});});
    box.appendChild(x);

    var cv=el('a','lk-btn lk-cv','キャンバスアートを見る');
    cv.href='/characters/canvas.html';cv.target='_blank';cv.rel='noopener';
    cv.addEventListener('click',function(){if(window.cmEvent)cmEvent('click_canvas_entry',{from:'like1000'});});
    box.appendChild(cv);

    if(r.code){
      var cb=el('button','lk-btn lk-code','確認コードを表示（投稿には載せないでください）');cb.type='button';
      cb.addEventListener('click',function(){
        var bx=el('div','lk-codebox');
        bx.appendChild(el('strong',null,String(r.code).replace(/^(.{4})(.{4})$/,'$1-$2')));
        bx.appendChild(document.createTextNode('公式Xからの連絡のときに、このコードをDMでお伝えください。'));
        cb.replaceWith(bx);
      });
      box.appendChild(cb);
    }

    var cl=el('button','lk-btn lk-close','とじる');cl.type='button';
    cl.addEventListener('click',function(){ov.remove();});
    box.appendChild(cl);

    ov.appendChild(box);
    document.body.appendChild(ov);
  }

  window.cmLike1000={
    hit:function(m,art){
      if(!m||load())return;
      save({goal:m.goal||1000,n:m.n,ts:m.ts||Date.now(),code:m.code||'',title:(art&&art.title)||'',artist:(art&&art.artist)||'',img:(art&&art.img)||''});
      if(window.cmEvent)cmEvent('like1000_hit',{});
      chip();open();
    },
    open:open
  };
  function boot(){ if(load())chip(); }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
