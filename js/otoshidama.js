// お年玉くじ（2027年1月2日〜1月7日）
// 使い方:
//   <script src="/js/otoshidama.js" data-auto="1"></script>       … 期間中、まだ引いていない人に窓を出す（トップ）
//   <script src="/js/otoshidama.js" data-bar=".char-hero"></script> … クーポンを持っている人に、その要素の上へ帯を出す（キャンバスの売り場）
//   <script src="/js/otoshidama.js" data-bar=".char-hero" data-kind="goods"></script> … ほかの商品の売り場（¥300引きの帯だけ出す）
//   cmOtoshidama.coupon(true)  … 持っているクーポンの番号（無ければ null）。決済に渡す。キャンバスが入っていない注文は coupon(false)＝¥300引きだけ
//   cmOtoshidama.okToGo(data)  … 決済の返事を見て、番号が自動で入らなかったときに確かめる
//   ?otoshidama=kuji|win|lose  … 見本（サーバーには何も送らない・何も保存しない）
(function(){
  var START=Date.UTC(2027,0,1,15), END=Date.UTC(2027,0,7,15), USE_BY=Date.UTC(2027,0,31,15);
  var KEY='cm_otoshidama', DKEY='cm_oty_d', SEEN='cm_oty_seen';
  var CANVAS_URL='/characters/canvas.html';
  var me=document.currentScript, AUTO=!!(me&&me.dataset.auto), BAR=(me&&me.dataset.bar)||'', GOODS=!!(me&&me.dataset.kind==='goods');
  var qs=new URLSearchParams(location.search);
  var PV=/^(kuji|win|lose)$/.test(qs.get('otoshidama')||'')?qs.get('otoshidama'):null;
  var SAMPLE={win:{result:'win',code:'FUKU見本見本',amount_off:3300},lose:{result:'lose',code:'OTOSHIDAMA300',amount_off:300}};
  var sent=null;

  function ls(k){try{return localStorage.getItem(k);}catch(e){return null;}}
  function load(){try{var r=JSON.parse(ls(KEY)||'null');return r&&r.result?r:null;}catch(e){return null;}}
  function save(v){try{localStorage.setItem(KEY,JSON.stringify(v));}catch(e){}}
  function inPeriod(){var n=Date.now();return n>=START&&n<END;}
  function internal(){return ls('cm_internal')==='1';}
  function today(){return new Date(Date.now()+9*3600e3).toISOString().slice(0,10);}
  function ev(name,p){try{if(window.cmEvent)window.cmEvent(name,p||{});}catch(e){}}
  function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
  function deviceId(){
    var d=ls(DKEY);
    if(!d){d=Array.from(crypto.getRandomValues(new Uint8Array(8))).map(function(x){return x.toString(16).padStart(2,'0');}).join('');try{localStorage.setItem(DKEY,d);}catch(e){}}
    return d;
  }
  // いま使える番号を持っているか
  function held(){var r=load();return r&&r.code&&Date.now()<USE_BY?r:null;}
  function coupon(hasCanvas){sent=null;var r=held();if(r&&r.result==='win'&&hasCanvas===false)r=null;sent=r?r.code:null;return sent;}
  function okToGo(data){
    if(!sent||!data||data.coupon_applied)return true;
    return confirm('お年玉クーポンを自動で使えませんでした（使用済み・期限切れなど）。\n割引なしの金額で進みますか？\n\n番号は、次の画面の「プロモーションコードを追加」に手で入れることもできます。');
  }
  // 窓を自動で出すか（ようこその窓は、これが true のあいだ出さない）
  function willOpen(){
    if(PV)return true;
    return AUTO&&inPeriod()&&!load()&&!internal()&&!qs.get('g')&&ls(SEEN)!==today();
  }

  var styled=false;
  function style(){
    if(styled)return;styled=true;
    var s=document.createElement('style');
    s.textContent=[
      '.oty-ov{position:fixed;inset:0;z-index:880;background:rgba(40,8,8,.72);display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:18px 14px 40px;-webkit-overflow-scrolling:touch;}',
      '.oty-in{width:100%;max-width:380px;margin:auto;font-family:inherit;}',
      '.oty-card{background:#fffaf0;border-radius:26px;padding:24px 20px 20px;text-align:center;border:4px solid #c8102e;box-shadow:0 14px 40px rgba(0,0,0,.4);color:#111;animation:otyIn .4s cubic-bezier(.2,1.4,.4,1);}',
      '@keyframes otyIn{from{transform:scale(.9);opacity:0;}to{transform:none;opacity:1;}}',
      '.oty-rb{display:inline-block;background:#c8102e;color:#fff;font-size:11px;font-weight:900;letter-spacing:.16em;padding:6px 18px;border-radius:20px;}',
      '.oty-ic{font-size:76px;line-height:1.1;margin:10px auto 0;display:block;width:-moz-fit-content;width:fit-content;}',
      '.oty-ic.shake{animation:otyShake .5s ease-in-out infinite;}',
      '@keyframes otyShake{0%,100%{transform:rotate(0);}25%{transform:rotate(-12deg);}75%{transform:rotate(12deg);}}',
      '.oty-h{font-size:24px;font-weight:900;margin-top:6px;line-height:1.35;}',
      '.oty-h.win{color:#c8102e;font-size:30px;}',
      '.oty-p{font-size:14px;font-weight:700;line-height:1.8;margin-top:10px;color:#222;}',
      '.oty-gift{font-size:14px;font-weight:800;line-height:1.7;margin-top:12px;background:#fff0d6;border-radius:14px;padding:10px 12px;text-align:left;}',
      '.oty-code{background:#fff;border:2px dashed #c8102e;border-radius:14px;padding:10px 12px;margin-top:14px;font-size:12px;font-weight:700;color:#555;line-height:1.6;}',
      '.oty-code strong{display:block;font-size:22px;letter-spacing:.08em;color:#111;font-family:ui-monospace,Menlo,monospace;word-break:break-all;-webkit-user-select:all;user-select:all;}',
      '.oty-btn{display:block;width:100%;border:none;cursor:pointer;font-family:inherit;font-size:16px;font-weight:900;border-radius:999px;padding:15px 16px;margin-top:12px;text-align:center;text-decoration:none;box-sizing:border-box;}',
      '.oty-go{background:#c8102e;color:#fff;}',
      '.oty-go[disabled]{opacity:.6;}',
      '.oty-sub{background:#fff;color:#111;border:2px solid #ddd;font-size:13px;padding:11px 16px;}',
      '.oty-nt{font-size:11.5px;color:#555;line-height:1.75;margin-top:14px;text-align:left;}',
      '.oty-nt li{margin-left:1.2em;}',
      '.oty-close{background:none;color:#fff;font-size:13px;font-weight:800;margin-top:6px;}',
      '.oty-chip{position:fixed;left:12px;bottom:14px;z-index:470;border:none;cursor:pointer;font-family:inherit;font-size:12px;font-weight:900;color:#fff;background:#c8102e;border-radius:999px;padding:10px 14px;box-shadow:0 6px 18px rgba(0,0,0,.25);}',
      '.oty-bar{margin:12px auto;max-width:960px;width:calc(100% - 24px);box-sizing:border-box;background:#fffaf0;color:#111;border:2px dashed #c8102e;border-radius:14px;padding:12px 16px;font-size:13px;font-weight:700;line-height:1.7;text-align:left;}',
      '.oty-bar b{color:#c8102e;}',
      '.oty-bar span{display:block;font-size:11.5px;font-weight:600;color:#555;}'
    ].join('');
    document.head.appendChild(s);
  }

  function copy(text,btn,codeEl){
    var done=function(ok){
      if(ok){btn.textContent='コピーしました ✓';}
      else{btn.textContent='コピーできませんでした。番号を長押しで選んでください';try{var r=document.createRange();r.selectNodeContents(codeEl);var sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);}catch(e){}}
      ev('otoshidama_copy',{ok:ok?1:0});
    };
    var old=function(){
      var ok=false;
      try{var ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.cssText='position:fixed;top:0;left:0;opacity:0;font-size:16px';document.body.appendChild(ta);ta.focus();ta.select();ta.setSelectionRange(0,text.length);ok=document.execCommand('copy');ta.remove();}catch(e){}
      done(ok);
    };
    try{if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){done(true);},old);return;}}catch(e){}
    old();
  }

  function notes(list){var ul=el('ul','oty-nt');list.forEach(function(t){ul.appendChild(el('li',null,t));});return ul;}
  var COMMON=['使えるのは 2027年1月31日（日）まで','この端末・このブラウザで注文すると、番号は自動で入ります。ほかの端末で注文するときは、決済画面の「プロモーションコードを追加」に番号を入れてください'];

  function close(){var ov=document.getElementById('otyOv');if(ov)ov.remove();if(!PV){try{localStorage.setItem(SEEN,today());}catch(e){}}chip();}
  function frame(){
    style();
    var old=document.getElementById('otyOv');if(old)old.remove();
    var ov=el('div','oty-ov');ov.id='otyOv';
    var inn=el('div','oty-in'),card=el('div','oty-card');
    card.setAttribute('role','dialog');card.setAttribute('aria-label','お年玉くじ');
    inn.appendChild(card);
    var c=el('button','oty-btn oty-close','とじる');c.type='button';c.addEventListener('click',close);inn.appendChild(c);
    ov.appendChild(inn);
    ov.addEventListener('click',function(e){if(e.target===ov)close();});
    document.body.appendChild(ov);
    return card;
  }
  function head(card){card.appendChild(el('div','oty-rb',PV?'2027 NEW YEAR（見本）':'2027 NEW YEAR'));}

  // 引く前
  function showKuji(){
    var card=frame();head(card);
    var ic=el('div','oty-ic','🧧');card.appendChild(ic);
    card.appendChild(el('div','oty-h','お年玉くじ'));
    card.appendChild(el('div','oty-p','あけましておめでとうございます。\nCHARAMARL から、新年のお年玉です。'));
    card.lastChild.style.whiteSpace='pre-line';
    var g=el('div','oty-gift');
    g.appendChild(el('div',null,'🎯 当たり：キャンバスアートを1点プレゼント（お好きな絵を選べます）'));
    g.appendChild(el('div',null,'🎟 ハズレでも：お買いものが ¥300引きになるクーポン（全商品で使えます）'));
    card.appendChild(g);
    var b=el('button','oty-btn oty-go','くじを引く');b.type='button';card.appendChild(b);
    var msg=el('div','oty-p');msg.hidden=true;card.appendChild(msg);
    card.appendChild(notes(['1月7日（木）まで。おひとり1回','ログインや登録はいりません']));
    b.addEventListener('click',function(){
      b.disabled=true;b.textContent='ガラガラ…';ic.classList.add('shake');msg.hidden=true;
      var t0=Date.now();
      var after=function(fn){setTimeout(fn,Math.max(0,1400-(Date.now()-t0)));};
      var fail=function(text){after(function(){ic.classList.remove('shake');b.disabled=false;b.textContent='もう一度ためす';msg.textContent=text;msg.hidden=false;});};
      if(PV){after(function(){showResult(SAMPLE[PV==='win'?'win':'lose']);});return;}
      fetch('/api/otoshidama',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'draw',d:deviceId()})})
        .then(function(r){return r.json();})
        .then(function(d){
          if(d&&d.state==='open'&&d.result){
            save({result:d.result,code:d.code||null,amount_off:d.amount_off,expires:d.expires,ts:Date.now()});
            ev('otoshidama_draw',{result:d.result,again:d.again?1:0});
            after(function(){showResult(load());});
          }
          else if(d&&d.state==='limit')fail('同じ回線から引ける回数をこえました。あした、またお試しください。');
          else if(d&&d.state==='ended')fail('お年玉くじは、1月7日で終わりました。ありがとうございました。');
          else if(d&&d.state==='before')fail('お年玉くじは、1月2日からです。');
          else fail('うまく引けませんでした。少し時間をおいて、もう一度お試しください。');
        })
        .catch(function(){fail('通信できませんでした。電波のよいところで、もう一度お試しください。');});
    });
    ev('otoshidama_view',{screen:'kuji'});
  }

  // 結果
  function showResult(r){
    var card=frame();head(card);
    var win=r.result==='win';
    card.appendChild(el('div','oty-ic',win?'🎉':'🎟'));
    if(win){
      card.appendChild(el('div','oty-h win','大当たり！'));
      card.appendChild(el('div','oty-p','キャンバスアートを1点、プレゼントします。\nお好きな絵を選んでください。'));
    }else if(r.code){
      card.appendChild(el('div','oty-h','ざんねん、ハズレ…'));
      card.appendChild(el('div','oty-p','でも、お年玉はあります。\nお買いものが ¥300引きになるクーポンをどうぞ。'));
    }else{
      card.appendChild(el('div','oty-h','ざんねん、ハズレ…'));
      card.appendChild(el('div','oty-p','¥300引きのクーポンは、配り終えました。\n引いてくださって、ありがとうございます。'));
    }
    card.querySelector('.oty-p').style.whiteSpace='pre-line';
    if(r.code){
      var box=el('div','oty-code',win?'あなたの番号（1回だけ使えます）':'クーポンの番号');
      var code=el('strong',null,r.code);box.appendChild(code);card.appendChild(box);
      var go=el('a','oty-btn oty-go',win?'絵を選びにいく →':'グッズを見る →');
      go.href=win?CANVAS_URL:'/#discover';
      go.addEventListener('click',function(e){
        ev('otoshidama_cta',{result:r.result});
        // トップにいるときは、窓をとじて「今買えるキャラクター」をひらく
        var se=!win&&!PV&&document.getElementById('shopEntry');
        if(se){e.preventDefault();close();se.click();}
      });
      if(PV)go.addEventListener('click',function(e){e.preventDefault();});
      card.appendChild(go);
      var cp=el('button','oty-btn oty-sub','番号をコピー');cp.type='button';
      cp.addEventListener('click',function(){copy(r.code,cp,code);});card.appendChild(cp);
      card.appendChild(notes(win
        ?['絵を選んで「今すぐ購入」へ進むと、キャンバスアート1点ぶん（¥3,300）が引かれます'].concat(COMMON,['お届けは日本国内のみ。受注生産のため、ご注文から約2〜3週間でお届けします','番号は人に見せないでください（使えるのは1回だけです）'])
        :['アクキー・ピンズ・キャンバスアートなど、どの商品にも使えます'].concat(COMMON,['お届けは日本国内のみです','クーポンは数にかぎりがあります（先着順）'])));
    }
    ev('otoshidama_view',{screen:r.result});
  }

  function open(){
    if(PV==='win'||PV==='lose'){showResult(SAMPLE[PV]);return;}
    if(PV){showKuji();return;}
    var r=load();
    if(r)showResult(r);else showKuji();
  }

  // 左下の小さなボタン（窓をとじたあと、もう一度ひらく）
  function chip(){
    var old=document.getElementById('otyChip');if(old)old.remove();
    if(PV||!AUTO||internal())return;
    var r=load(),text=null;
    if(!r&&inPeriod())text='🧧 お年玉くじ';
    else if(held())text=r.result==='win'?'🎉 お年玉（当たり）':'🎟 お年玉クーポン';
    if(!text)return;
    style();
    var b=el('button','oty-chip',text);b.id='otyChip';b.type='button';
    if(document.getElementById('lkChip'))b.style.bottom='62px';
    b.addEventListener('click',open);
    document.body.appendChild(b);
  }

  // 売り場の帯
  function bar(){
    var r=(PV&&SAMPLE[PV])||held(),at=BAR&&document.querySelector(BAR);
    if(!r||!at)return;
    if(GOODS&&(r.result==='win'||window.__cmCoupon))return;   // ほかの商品の売り場は ¥300引きだけ。べつのクーポンで来た人には出さない
    style();
    var d=el('div','oty-bar');
    if(r.result==='win'){
      d.appendChild(el('b',null,'🎉 お年玉くじ 当たり'));
      d.appendChild(document.createTextNode('：お好きな絵を選んで「今すぐ購入」へ。キャンバスアート1点ぶん（¥3,300）が引かれます。'));
    }else{
      d.appendChild(el('b',null,'🎟 お年玉クーポン'));
      d.appendChild(document.createTextNode('：「今すぐ購入」へ進むと、¥300引きになります。'));
    }
    d.appendChild(el('span',null,'番号は自動で入ります（'+r.code+'）。2027年1月31日まで'+(r.result==='win'?'・1回だけ':'')+'。'));
    at.insertAdjacentElement('beforebegin',d);
    ev('otoshidama_bar',{result:r.result});
  }

  window.cmOtoshidama={coupon:coupon,okToGo:okToGo,willOpen:willOpen,open:open};

  function start(){
    if(BAR)bar();
    if(!AUTO&&!PV)return;
    if(willOpen())setTimeout(open,PV?100:600);else chip();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
