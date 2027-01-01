/* Forma: личная ссылка клиенту, вход (Telegram, Яндекс, VK) и мягкая анкета после первой тренировки.
   Работает в оболочке приложения (index.html): использует FS, NET, build, show, landClose, landOpen, cur. */
var SHARE=(function(){
 function HK(){return window.__forma&&window.__forma.hooks}
 /* функции оболочки живут внутри index.html и доступны через window.__forma.sh */
 function SH(){return (window.__forma&&window.__forma.sh)||{}}
 function build(){SH().build()} function show(t){SH().show(t)} function warm(t){SH().warm(t)}
 function landClose(f){SH().landClose(f)} function landOpen(){SH().landOpen()} function bcast(k){SH().bcast(k)}
 var BOX=null,CUR_KIND="",pollT=0;
 function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
 function ls(k,v){try{if(v===undefined)return localStorage.getItem(k);if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){}return null}
 function obj(x){return x&&typeof x==="object"&&!Array.isArray(x)?x:{}}
 function arr(x){return Array.isArray(x)?x:[]}
 function net(){return typeof NET!=="undefined"&&NET.on()}
 function iso(){var d=new Date();return d.getFullYear()+"-"+("0"+(d.getMonth()+1)).slice(-2)+"-"+("0"+d.getDate()).slice(-2)}
 function appUrl(){return location.origin+location.pathname.replace(/index\.html$/,"")}
 function codeFrom(t){t=String(t||"").trim();var gm=t.match(/[?&]g=(G[A-Za-z0-9]{11})(?![A-Za-z0-9])/i);if(gm)return gm[1].toUpperCase();if(/^G[A-HJ-NP-Z2-9]{11}$/i.test(t))return t.toUpperCase();var m=t.match(/[?&]k=([A-Za-z0-9]{10})(?![A-Za-z0-9])/);if(m)return m[1].toUpperCase();return /^[A-HJ-NP-Z2-9]{10}$/i.test(t)?t.toUpperCase():""}
 function plural(n,a){var m=n%10,h=n%100;return n+" "+(m===1&&h!==11?a[0]:m>=2&&m<=4&&(h<12||h>14)?a[1]:a[2])}

 /* ---------- оформление ---------- */
 var CSS="#shx{position:fixed;inset:0;z-index:2147483600;background:#fff;color:#2A2A33;font-family:Onest,system-ui,sans-serif;overflow:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y}"+
 "#shx.sheet{background:rgba(20,20,24,.42);display:flex;align-items:flex-end;justify-content:center}"+
 "#shx .in{box-sizing:border-box;max-width:520px;margin:0 auto;padding:calc(env(safe-area-inset-top,0px) + 28px) 22px calc(env(safe-area-inset-bottom,0px) + 26px);width:100%}"+
 "#shx.sheet .in{background:#fff;border-radius:24px 24px 0 0;padding-top:22px;max-height:92%;overflow:auto}"+
 "#shx h2{font-weight:300;font-size:27px;line-height:1.2;margin:6px 0 8px}#shx p{font-size:15px;line-height:1.45;color:#6B6B75;margin:0 0 14px}"+
 "#shx .cap{font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#F26B4E}"+
 "#shx .card{border:1px solid #EDEDEF;border-radius:18px;padding:14px 16px;margin:0 0 10px}#shx .card b{display:block;font-weight:500;font-size:16px}#shx .card small{display:block;color:#8A8A93;font-size:13px;margin-top:3px}"+
 "#shx .w{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px solid #F3F3F5;font-size:14px}#shx .w:first-of-type{margin-top:8px}#shx .w span:last-child{color:#8A8A93;white-space:nowrap}"+
 "#shx button,#shx a.btn{font-family:inherit;cursor:pointer}"+
 "#shx .btn{display:block;box-sizing:border-box;width:100%;text-align:center;text-decoration:none;border:0;border-radius:16px;background:#2A2A33;color:#fff;font-size:16px;padding:16px;margin:10px 0 0}"+
 "#shx .btn.go{background:#F26B4E}#shx .btn.sec{background:#F4F4F6;color:#2A2A33}#shx .btn[disabled],#shx .btn[aria-disabled]{opacity:.45}"+
 "#shx .lnk{display:block;width:100%;background:none;border:0;color:#8A8A93;font-size:14px;padding:14px}"+
 "#shx .chips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}#shx .chip{border:1px solid #E6E6EA;background:#fff;color:#2A2A33;border-radius:999px;padding:10px 15px;font-size:14px}#shx .chip.on{background:#2A2A33;border-color:#2A2A33;color:#fff}"+
 "#shx input{box-sizing:border-box;width:100%;font-family:inherit;font-size:16px;color:#2A2A33;border:1px solid #E6E6EA;border-radius:14px;padding:13px 14px;background:#fff;margin:0 0 12px;-webkit-appearance:none;min-height:48px}"+
 "#shx label{display:block;font-size:13px;color:#8A8A93;margin:0 0 6px}#shx .two{display:flex;gap:10px}#shx .two>div{flex:1;min-width:0}"+
 "#shx.mid .in{min-height:100%;display:flex;flex-direction:column;justify-content:center;text-align:center}#shx.mid h2{font-size:min(27px,6.6vw);white-space:nowrap}#shx.mid p{font-size:min(15px,3.5vw);white-space:nowrap}#shx.mid .fine{text-wrap:balance}#shx .ids{display:flex;justify-content:center;gap:26px;margin:26px 0 8px}#shx .id{display:flex;flex-direction:column;align-items:center;gap:10px;width:84px;padding:0;border:0;background:none;color:#6B6B75;font-size:13px;white-space:nowrap;text-decoration:none;cursor:pointer}#shx .id i{width:64px;height:64px;border-radius:50%;display:grid;place-items:center;color:#fff;font-style:normal;font-weight:500;font-size:19px;box-shadow:0 10px 24px rgba(23,23,26,.16);transition:transform .2s}#shx .id svg{display:block}#shx .agree{display:flex;align-items:center;justify-content:center;gap:4px;margin:14px -14px 0;color:#6B6B75;font-size:10.5px;white-space:nowrap}#shx .a{border:0;background:none;padding:0;font-size:inherit;color:inherit;text-decoration:underline}#shx .box{flex:none;width:32px;height:44px;border:0;background:none;padding:0;display:grid;place-items:center}#shx .box b{width:18px;height:18px;box-sizing:border-box;border:1.5px solid #8E8E96;border-radius:5px;display:block}#shx .box.bad b{border-color:#B8321A}#shx .box[aria-checked=true] b{border-color:#2A2A33;background:#2A2A33 url(data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2012%2012%27%3E%3Cpath%20d=%27M2%206.2l2.6%202.6L10%203.4%27%20fill=%27none%27%20stroke=%27%23fff%27%20stroke-width=%271.8%27/%3E%3C/svg%3E) center/12px no-repeat}@media(max-width:389px){#shx .agree{margin:14px 0 0;font-size:12px;white-space:normal;text-align:left}}#shx .rows{text-align:left;padding:2px 16px;margin-top:14px}#shx .rw{display:flex;justify-content:space-between;align-items:center;min-height:48px;font-size:15px}#shx .rw em{font-style:normal;color:#6B6B75}#shx .rw .a{min-height:44px;font-size:15px}#shx .err.ok{color:#2E7D4F}#shx .btn.red{background:#B8321A}#shx.pol .in{height:100%;display:flex;flex-direction:column}#shx.pol iframe{flex:1;border:0;width:100%}#shx .id:active i{transform:scale(.94)}#shx .id[disabled],#shx .id[aria-disabled]{opacity:.45}#shx .url{word-break:break-all;background:#F6F6F8;border-radius:14px;padding:13px 14px;font-size:14px;margin:0 0 4px;user-select:all;-webkit-user-select:all}"+
 "#shx .qr{display:flex;justify-content:center;margin:10px 0}#shx .qr svg{width:min(72vw,300px);height:auto}"+
 "#shx .fine{font-size:13px;color:#8A8A93;margin:10px 2px 18px;text-align:center}#shx .err{color:#D6452B;font-size:14px;min-height:0;margin:8px 0 0}";
 function css(){if(document.getElementById("shxcss"))return;var s=document.createElement("style");s.id="shxcss";s.textContent=CSS;document.head.appendChild(s)}
 function close(){clearTimeout(pollT);if(BOX){BOX.remove();BOX=null}CUR_KIND=""}
 function open(kind,html,sheet){css();clearTimeout(pollT);if(!BOX){BOX=document.createElement("div");BOX.id="shx";document.body.appendChild(BOX)}
  BOX.className=sheet?"sheet":kind==="sign"?"mid":kind==="policy"?"pol":"";CUR_KIND=kind;BOX.innerHTML='<div class="in">'+html+'</div>';BOX.scrollTop=0;
  BOX.onclick=function(e){if(sheet&&e.target===BOX)close()};return BOX}
 function $(s){return BOX&&BOX.querySelector(s)}
 function on(s,fn){var e=$(s);if(e)e.onclick=fn}
 function err(t){var e=$("#shErr");if(e)e.textContent=t||""}

 /* ---------- тренер: ссылка и QR ---------- */
 function invite(m){
  if(!net()){open("inv",'<h2>Нет связи с сервером</h2><p>Ссылка клиенту работает только на сайте appforma.pro.</p><button class="btn sec" id="shX">Закрыть</button>',true);on("#shX",close);return}
  var head='<div class="cap">'+esc(m.name||"Клиент")+'</div>';
  open("inv",head+'<h2>Готовим ссылку…</h2><p>'+esc(arr(m.items).map(function(x){return x.name}).join(", "))+'</p>',true);
  var items=arr(m.items).slice(0,10);
  NET.raw("POST","/v1/coach/invites",{localKey:m.uid,name:m.name||"",items:items,by:String(obj(FS.get("profile")).name||"").trim()}).then(function(r){
   noteSent(m.uid,items);syncInvites();
   if(CUR_KIND!=="inv")return;
   if(r.bound&&r.linked){open("inv",head+'<h2>Программа отправлена</h2><p>Клиент уже входит в Forma под своим аккаунтом, программа появилась у него. Ссылка не нужна.</p><button class="btn" id="shX">Готово</button>',true);on("#shX",close);return}
   var url=appUrl()+"?k="+r.code,first=String(m.name||"").trim().split(/\s+/)[0],
    text=(first?first+", ваша":"Ваша")+" программа тренировок в Forma. Откройте ссылку и нажмите «Открыть программу»:";
   open("inv",head+'<h2>'+(r.linked?"Отправлено и ссылка готова":"Ссылка готова")+'</h2><p>'+(r.linked?"Программа уже у клиента. Ссылка пригодится, чтобы открыть кабинет на другом телефоне.":esc(items.map(function(x){return "«"+x.name+"»"}).join(", "))+" откроется у клиента без анкеты.")+'</p><div class="url" id="shUrl">'+esc(url)+'</div>'+
    '<button class="btn go" id="shSend">Отправить ссылку</button><button class="btn sec" id="shCopy">Скопировать</button><button class="btn sec" id="shQr">Показать QR в зале</button><div class="fine">Ссылка личная: действует 7 дней, открыть можно 3 раза. Не публикуйте её.</div><button class="lnk" id="shX">Закрыть</button>',true);
   on("#shX",close);
   function copy(){var done=function(){var b=$("#shCopy");if(b)b.textContent="Скопировано"};
    try{navigator.clipboard.writeText(text+"\n"+url).then(done,old)}catch(e){old()}
    function old(){try{var t=document.createElement("textarea");t.value=text+"\n"+url;document.body.appendChild(t);t.select();document.execCommand("copy");t.remove();done()}catch(e){}}}
   on("#shCopy",copy);
   on("#shSend",function(){if(navigator.share)navigator.share({text:text+"\n"+url}).catch(function(){});else copy()});
   on("#shQr",function(){qr(url,function(svg){open("inv",head+'<h2>Наведите камеру телефона</h2><p>Клиент открывает обычную камеру и нажимает на всплывшую ссылку.</p><div class="qr">'+(svg||'<div class="url">'+esc(url)+'</div>')+'</div><button class="btn" id="shX">Готово</button>',true);on("#shX",close)})});
  },function(e){if(CUR_KIND!=="inv")return;
   open("inv",head+'<h2>Не получилось</h2><p>'+(e&&e.status===403?"Ссылки может создавать только тренер. Войдите кодом тренера.":e&&e.status?"Сервер не принял программу. Проверьте, что в ней есть упражнения.":"Нет интернета. Попробуйте ещё раз, когда появится связь.")+'</p><button class="btn" id="shR">Повторить</button><button class="lnk" id="shX">Закрыть</button>',true);
   on("#shR",function(){invite(m)});on("#shX",close)})}
 function noteSent(id,items){var s=obj(FS.get("set"));s.sent=obj(s.sent);var a=arr(s.sent[id]);items.forEach(function(x){a.unshift({k:x.kind,n:x.name,d:iso(),t:Date.now(),y:x.key})});s.sent[id]=a.slice(0,30);FS.set("set",s);bc("set")}
 function qr(url,cb){function draw(){try{var m=new ZXing.QRCodeWriter().encode(url,ZXing.BarcodeFormat.QR_CODE,0,0,new Map()),w=m.getWidth(),p="";
    for(var y=0;y<w;y++)for(var x=0;x<w;x++)if(m.get(x,y))p+="M"+x+" "+y+"h1v1h-1z";
    cb('<svg viewBox="0 0 '+w+" "+w+'" shape-rendering="crispEdges" role="img" aria-label="QR-код ссылки"><rect width="'+w+'" height="'+w+'" fill="#fff"/><path d="'+p+'" fill="#000"/></svg>')}catch(e){cb("")}}
  if(window.ZXing){draw();return}var s=document.createElement("script");s.src="lib/zxing.min.js";s.onload=draw;s.onerror=function(){cb("")};document.head.appendChild(s)}

 /* статусы ссылок у тренера; клиент открыл: его карточка на телефоне тренера переезжает на аккаунт клиента */
 var syncing=false,again=false;
 function bc(k){try{bcast(k)}catch(e){}}
 function syncInvites(){
  if(!net())return;var sy=obj(FS.get("sync"));if(sy.role!=="coach")return;
  if(syncing){again=true;return}syncing=true;
  NET.raw("GET","/v1/coach/invites").then(function(r){
   var s=obj(FS.get("set")),inv={},pg=obj(FS.get("progs")),pgCh=false,moved=false;
   s.lcl=obj(s.lcl);s.lclx=obj(s.lclx);s.sent=obj(s.sent);s.cxh=obj(s.cxh);
   arr(r.invites).forEach(function(i){
    var key=i.linked?i.userId:i.localKey;
    inv[key]={o:i.openedAt,last:i.last,active:i.active,code:i.code,c:i.createdAt,bound:i.bound,local:i.localKey};
    if(i.linked&&i.userId!==i.localKey){
     if(s.lcl[i.localKey]){s.lclx[i.userId]=s.lcl[i.localKey];delete s.lcl[i.localKey];moved=true}
     if(s.sent[i.localKey]){s.sent[i.userId]=s.sent[i.localKey].concat(arr(s.sent[i.userId])).slice(0,30);delete s.sent[i.localKey];moved=true}
     if(s.cxh[i.localKey]){s.cxh[i.userId]=s.cxh[i.localKey].concat(arr(s.cxh[i.userId]));delete s.cxh[i.localKey];moved=true}
     arr(pg.programs).forEach(function(p){if(p&&p.forClient===i.localKey){p.forClient=i.userId;pgCh=true}})}});
   var ch=moved||JSON.stringify(inv)!==JSON.stringify(s.inv||{});s.inv=inv;
   if(ch){FS.set("set",s);bc("set");bc("sync")}if(pgCh){FS.set("progs",pg);bc("progs")}
   if(moved&&NET.refresh)NET.refresh();
  }).catch(function(){}).then(function(){syncing=false;if(again){again=false;syncInvites()}})}

 /* ---------- клиент: открыть ссылку ---------- */
 var JK="";
 function dropQuery(){try{history.replaceState(null,"",location.pathname)}catch(e){}}
 function leave(){dropQuery();close();if(FS.get("ob")===1){try{show("home")}catch(e){}}else{try{landOpen()}catch(e){}}
  try{NET.init(HK())}catch(e){}}
 /* ссылка-подарок: одна программа одному человеку, без анкеты и без доступа тренера к данным */
 function base(){return String(ls("fnet.api")||"").replace(/\/+$/,"")}
 function gift(code){
  JK=code;try{landClose(true)}catch(e){}
  open("join",'<div class="cap">Forma</div><h2>Открываем подарок…</h2>');
  NET.raw("GET","/v1/gift/"+code,null,true).then(function(g){
   if(g.state!=="open"&&g.state!=="used"){giftEnd("Срок ссылки вышел","Попросите прислать новую.");return}
   var size=g.type==="gym"?plural(g.n,["тренировка","тренировки","тренировок"]):g.type==="course"?plural(g.n,["видеоурок","видеоурока","видеоуроков"]):"Все программы и курсы";
   open("join",'<div class="cap">Подарок в Forma</div><h2>Вам открыли «'+esc(g.name)+'»</h2>'+(g.cover?'<img src="'+esc(base()+g.cover)+'" alt="" style="display:block;width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:22px;margin:16px 0 0;background:#E7DED3">':"")+
    '<div class="card"><b>'+esc(size)+'</b><small>'+esc(g.pitch||"")+'</small></div><p>'+(g.days?"Доступ на "+plural(g.days,["день","дня","дней"])+", платить не нужно.":"Доступ навсегда, платить не нужно.")+'</p>'+
    '<button class="btn go" id="shGo">Забрать подарок</button><div class="err" id="shErr" role="alert"></div><div class="fine">Нажимая «Забрать подарок», вы соглашаетесь на обработку данных о ваших занятиях в Forma. Forma не заменяет врача.</div><button class="lnk" id="shX">Не сейчас</button>');
   on("#shX",leave);on("#shGo",function(){var b=$("#shGo");b.disabled=true;b.textContent="Открываем…";err("");NET.use(HK());
    NET.raw("POST","/v1/gift/"+code+"/claim",{}).then(function(r){taken(g,r.id)},function(e){var c=e&&e.message;
     if(c==="gift_used"){giftEnd("Подарок уже забрали","Эта ссылка работает один раз. Если забирали вы, войдите в свой кабинет.",1);return}
     b.disabled=false;b.textContent="Забрать подарок";err(c==="own_gift"?"Это ваша ссылка. Отправьте её человеку.":c==="gift_late"?"Срок ссылки вышел. Попросите новую.":"Не получилось. Проверьте интернет и попробуйте ещё раз.")})})
  },function(e){giftEnd(e&&e.status===404?"Ссылка не работает":"Нет связи",e&&e.status===404?"Попросите прислать новую.":"Проверьте интернет и попробуйте ещё раз.")})}
 function giftEnd(t,p,s){open("join",'<div class="cap">Forma</div><h2>'+t+'</h2><p>'+p+'</p>'+(s?'<button class="btn" id="shS">Войти</button>':"")+'<button class="lnk" id="shX">Перейти в приложение</button>');on("#shS",function(){signin("gift")});on("#shX",leave)}
 function taken(g,id){
  var P=obj(FS.get("profile"));if(!P.created){P.created=iso();FS.set("profile",P)}FS.set("ob",1);dropQuery();
  ls("forma.vgift",id);ls("forma.vshop",String(Date.now()));build();
  var go=function(){close();setTimeout(function(){show("work");NET.init(HK())},60)};
  open("join",'<div class="cap">Готово</div><h2>«'+esc(g.name)+'» у вас</h2><p>'+(g.type==="plus"?"Все программы открыты во вкладке «Тренировки».":"Ждёт вас во вкладке «Тренировки».")+' Войдите, чтобы подарок не потерялся и открывался на любом телефоне.</p><button class="btn go" id="shS">Войти и сохранить</button><button class="btn sec" id="shX">Сразу к тренировкам</button>');
  on("#shX",go);NET.api("methods").then(function(m){if(m.phone){var b=$("#shS");if(b)b.remove()}},function(){});on("#shS",function(){signin("after")})}
 function join(code){
  if(code.length===12){gift(code);return}
  JK=code;try{landClose(true)}catch(e){}
  open("join",'<div class="cap">Forma</div><h2>Открываем вашу программу…</h2>');
  NET.raw("GET","/v1/join/"+code,null,true).then(preview,function(e){
   var gone=e&&e.status===404;
   open("join",'<div class="cap">Forma</div><h2>'+(gone?"Ссылка не работает":"Нет связи")+'</h2><p>'+(gone?"Попросите тренера прислать новую ссылку.":"Проверьте интернет и попробуйте ещё раз.")+'</p>'+(gone?"":'<button class="btn" id="shR">Повторить</button>')+'<button class="lnk" id="shX">Перейти в приложение</button>');
   on("#shR",function(){join(code)});on("#shX",leave)})}
 function preview(p){
  var first=String(p.name||"").trim().split(/\s+/)[0],cards="",pain={};
  arr(p.items).forEach(function(x){var ws=x.kind==="prog"?arr(x.data.workouts):[x.data];
   cards+='<div class="card"><b>'+esc(x.name)+'</b><small>'+(x.kind==="prog"?plural(ws.length,["тренировка","тренировки","тренировок"]):"Тренировка")+'</small>'+
    ws.slice(0,7).map(function(w){return '<div class="w"><span>'+esc(w.name||x.name)+'</span><span>'+plural(arr(w.ex).length,["упражнение","упражнения","упражнений"])+'</span></div>'}).join("")+'</div>'});
  open("join",'<div class="cap">'+(p.coach&&p.coach!=="Тренер"?"От тренера: "+esc(p.coach):"От вашего тренера")+'</div><h2>'+(first?esc(first)+", ваша программа готова":"Ваша программа готова")+'</h2>'+cards+
   '<p style="margin:16px 0 8px;color:#2A2A33">Что-то беспокоит? <span style="color:#9A9AA3">можно пропустить</span></p><div class="chips" id="shP">'+["Колени","Спина","Плечи","Ничего"].map(function(k){return '<button class="chip" data-p="'+k+'">'+k+'</button>'}).join("")+'</div>'+
   '<button class="btn go" id="shGo">Открыть программу</button><div class="err" id="shErr" role="alert"></div>'+
   '<div class="fine">Нажимая «Открыть программу», вы соглашаетесь на обработку ваших данных о тренировках и самочувствии и на доступ к ним тренера. Forma не заменяет врача.</div>');
  $("#shP").onclick=function(e){var b=e.target.closest("[data-p]");if(!b)return;var k=b.dataset.p;
   if(k==="Ничего"){pain={};}else{if(pain[k])delete pain[k];else pain[k]=1}
   [].forEach.call(this.children,function(c){c.classList.toggle("on",k==="Ничего"?c===b:!!pain[c.dataset.p])})};
  on("#shGo",function(){var b=$("#shGo");b.disabled=true;b.textContent="Открываем…";err("");accept(Object.keys(pain),function(msg){b.disabled=false;b.textContent="Открыть программу";err(msg)})})}
 function hasData(){return FS.get("ob")===1&&(arr(FS.get("hist")).length>0||arr(obj(FS.get("progs")).programs).length>0||!!obj(FS.get("profile")).created)}
 function accept(cau,fail){
  NET.use(HK());var had=hasData();
  NET.join(JK,had).then(function(j){
   var own=had,P=obj(FS.get("profile"));
   if(!P.name&&j.name)P.name=j.name;
   if(!P.created)P.created=iso();
   if(!P.coach||P.coach.mode!=="coach")P.coach={mode:j.linked?"has":obj(P.coach).mode||"self",code:j.linked?j.coach.code:obj(P.coach).code||"",name:j.linked?j.coach.name:obj(P.coach).name||""};
   if(cau.length){var a=arr(P.cau).slice();cau.forEach(function(c){if(a.indexOf(c)<0)a.push(c)});P.cau=a;var cx=SH().keys&&SH().keys({cau:a});if(cx)P.cx=cx}
   FS.set("profile",P);
   var sy=obj(FS.get("sync"));sy.role="client";sy.status="ok";FS.set("sync",sy);
   var first=null;arr(j.items).forEach(function(x){var id=NET.addProgram(x.kind,x.name,x.data,"k:"+x.key);if(!first)first=id});
   if(first){var pl=obj(FS.get("plan"));pl.prog=first;pl.since=new Date().toISOString().slice(0,10);FS.set("plan",pl)}
   FS.set("ob",1);
   if(!own)ls("forma.join",JSON.stringify({t:Date.now(),asked:0}));
   var done=function(){dropQuery();close();build();setTimeout(function(){show("home");try{warm("home")}catch(e){}NET.init(HK());NET.seen()},60)};
   NET.pull().then(done,done);
  }).catch(function(e){var c=e&&e.message;
   if(c==="login_required"){signin("join");return}
   try{console.warn("join",c)}catch(x){}
   fail(c==="link_used"?"Эту ссылку уже открывали 3 раза. Попросите тренера прислать новую.":c==="link_expired"?"Срок ссылки вышел. Попросите тренера прислать новую.":c==="coach_cannot_join"?"Это телефон тренера: ссылку открывает клиент на своём телефоне.":c==="code_not_found"?"Ссылка больше не работает.":"Не получилось. Проверьте интернет и попробуйте ещё раз.")})}

 /* ---------- вход: Яндекс ID, VK ID (Telegram, если включён). Кабинет один, способы входа — ключи к нему ---------- */
 var CONSENT_V="2027-01",AGR=false,PN={yandex:"Яндекс ID",vk:"VK ID"};
 var IC={yandex:'<svg style="width:16.7px;height:22px" viewBox="0 0 536 707" aria-hidden="true"><path fill="#fff" d="M0 707 160 431Q91 413 47.5 362Q4 311 4 225Q4 163 23.5 120.5Q43 78 78 51Q113 24 162 12Q211 0 269 0H536V707H430V450H265L121 707ZM430 355V97H265Q213 97 179 110.5Q145 124 127.5 152Q110 180 110 224Q110 277 135 305.5Q160 334 200.5 344.5Q241 355 287 355Z"/></svg>',vk:'<svg style="width:35.2px;height:22px" viewBox="6 8.5 12 7.5" aria-hidden="true"><path fill="#fff" d="M12.6095 16C8.55576 16 6.09636 13.1823 6 8.5H8.05309C8.1171 11.9395 9.67903 13.397 10.8764 13.6967V8.5H12.8439V11.4683C13.9988 11.3401 15.2076 9.98991 15.614 8.5H17.5505C17.2406 10.3321 15.9246 11.6823 14.9948 12.2392C15.9253 12.6895 17.4225 13.8682 18 16H15.8714C15.4219 14.5749 14.321 13.4712 12.8446 13.3213V16H12.6095Z"/></svg>',tg:'<svg style="width:26.6px;height:22px" viewBox="4.54 7.22 13.04 10.8" aria-hidden="true"><path fill="#fff" d="M16.906 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>'};
 var TX={after:["Вход в личный кабинет","Сохраните свой прогресс.","Позже"],landing:["Вход в личный кабинет","Сохраните свой прогресс.","Назад"],join:["Войдите в свой кабинет","Программа тренера откроется в нём.","Назад"],
  add:["Ещё один способ входа","Кабинет останется тем же.","Назад"],out:["Войдите снова","Ваш вход был закрыт, данные на месте.","Позже"],profile:["Вход в личный кабинет","Сохраните свой прогресс.","Назад"]};
 function tx(f){return TX[f]||TX.profile}
 function back(from){if(from==="join"||from==="gift")join(JK);else if(from==="add")account();else{close();if(ls("forma.vgift"))try{show("work");NET.init(HK())}catch(e){}}}
 function head(t,p,cap){return '<div class="cap">'+(cap||"Авторизация")+'</div><h2>'+t+'</h2>'+(p?'<p>'+p+'</p>':"")}
 function msg(from,t,p,btn,fn){open("sign",head(t,p)+'<button class="btn" id="shG">'+btn+'</button><button class="lnk" id="shX">'+tx(from)[2]+'</button>');on("#shG",fn);on("#shX",function(){NET.oaDrop();back(from)})}
 function signin(from,note){
  if(!net())return;NET.use(HK());
  open("sign",head("Загружаем…"));
  NET.api("methods").then(function(m){
   if(CUR_KIND!=="sign")return;
   if(m.acc&&(from==="profile"||from==="after")){account();return}
   if(m.out&&from==="profile")from="out";
   if(!m.telegram&&!m.vk&&!m.yandex){open("sign",head("Вход ещё не включён","Сделайте копию данных в «Профиле».")+'<button class="btn" id="shX">Закрыть</button>');on("#shX",function(){back(from)});return}
   var T=tx(from);
   open("sign",head(T[0],T[1])+'<div class="ids">'+
    (m.yandex?'<button class="id" data-pr="yandex" aria-label="Войти с Яндекс ID"><i style="background:#FC3F1D">'+IC.yandex+'</i>Яндекс ID</button>':"")+
    (m.vk?'<button class="id" data-pr="vk" aria-label="Войти с VK ID"><i style="background:#0077FF">'+IC.vk+'</i>VK ID</button>':"")+
    (m.telegram&&from!=="add"?'<a class="id" id="shTg" target="_blank" rel="noopener" aria-disabled="true" aria-label="Войти через Telegram"><i style="background:#2AABEE">'+IC.tg+'</i>Telegram</a>':"")+'</div>'+
    (from==="add"?"":'<div class="agree"><button class="box" id="shAg" role="checkbox" aria-checked="'+AGR+'" aria-label="Согласие с политикой конфиденциальности"><b></b></button><span>Продолжая, вы соглашаетесь с <button class="a" id="shPol">политикой конфиденциальности</button></span></div>')+
    '<div class="err" id="shErr" role="alert"></div><button class="lnk" id="shX">'+T[2]+'</button>');
   if(note)err(note);
   on("#shX",function(){back(from)});
   on("#shAg",function(){AGR=!AGR;this.setAttribute("aria-checked",AGR);this.classList.remove("bad");err("")});
   on("#shPol",function(){open("policy",'<iframe title="Политика конфиденциальности" src="privacy.html"></iframe><button class="btn" id="shX">Назад</button>');on("#shX",function(){signin(from)})});
   function agreed(){if(AGR||from==="add")return true;var b=$("#shAg");b.classList.add("bad");err("Отметьте согласие");return false}
   if(m.telegram&&from!=="add"){var a=$("#shTg"),nonce="";
    var get=function(){return NET.api("tg-start",{}).then(function(r){if(CUR_KIND!=="sign"||!a.isConnected)return;nonce=r.nonce;a.href=r.url;a.removeAttribute("aria-disabled")},function(){err("Telegram сейчас недоступен")})};
    a.onclick=function(e){if(!agreed()){e.preventDefault();return}if(!nonce){get();return}
     setTimeout(function(){if(CUR_KIND!=="sign")return;
      open("sign",head("Подтвердите вход","В Telegram нажмите «Войти в Forma» и вернитесь.")+'<a class="btn" target="_blank" rel="noopener" href="'+esc(a.href)+'">Открыть Telegram ещё раз</a><div class="err" id="shErr" role="alert"></div><button class="lnk" id="shX">Отмена</button>');
      on("#shX",function(){signin(from)});poll(nonce,from,Date.now())},0)};
    get()}
   [].forEach.call(BOX.querySelectorAll("[data-pr]"),function(b){b.onclick=function(){if(!agreed())return;b.disabled=true;err("");
    NET.api("oauth-start",{provider:b.dataset.pr,from:from,code:JK,consent:from==="add"?"":CONSENT_V}).then(function(r){waiting(from,b.dataset.pr,r.url);location.href=r.url},
     function(e){b.disabled=false;err(e&&e.status===429?"Слишком много попыток. Повторите позже":e&&e.status?"Не получилось. Попробуйте ещё раз":"Нет интернета")})}});
  },function(){open("sign",head("Нет связи","Тренироваться можно и без интернета.")+'<button class="btn" id="shR">Повторить</button><button class="lnk" id="shX">Закрыть</button>');on("#shR",function(){signin(from)});on("#shX",function(){back(from)})})}
 /* человек ушёл подтверждать к провайдеру: ждём ответа сервера, в каком бы окне он ни подтвердил */
 function waiting(from,pr,url){
  open("sign",head("Подтвердите вход","Откроется "+(PN[pr]||"сервис")+", затем вернитесь сюда.")+(url?'<a class="btn" href="'+esc(url)+'">Открыть '+(PN[pr]||"")+' ещё раз</a>':"")+'<div class="err" id="shErr" role="alert"></div><button class="lnk" id="shX">Отмена</button>');
  on("#shX",function(){NET.oaDrop();signin(from)});
  if(url){clearTimeout(oaT);oaT=setTimeout(function(){check(from,false)},2500)}else check(from,false)}   /* страница сейчас уйдёт к провайдеру: результат заберёт та, что откроется после */
 function check(from,quiet){clearTimeout(pollT);clearTimeout(oaT);
  var o=NET.oaGet();if(!o){if(!quiet&&CUR_KIND==="sign")signin(from,"Время входа вышло, начните ещё раз");return}
  if(document.visibilityState==="hidden"){oaT=setTimeout(function(){check(from,quiet)},1000);return}
  var next=function(){oaT=setTimeout(function(){check(from,quiet)},2000)};
  if(!quiet&&CUR_KIND!=="sign")quiet=true;
  NET.api("oauth-check").then(function(r){
   if(r.status==="ok"||r.token){signed(r,from);return}
   if(r.status==="new"){newCab(from);return}
   if(r.status==="denied"){signin(from,"Вход отменён, можно выбрать другой способ");return}
   if(r.status==="taken"&&r.can){twoCabs(r.n);return}
   if(r.status==="taken"){signin(from,"Этот аккаунт уже привязан к другому кабинету");return}
   if(r.status==="error"){signin(from,"Не получилось войти. Попробуйте ещё раз");return}
   next()},function(e){if(e&&e.status===410){if(!quiet)signin(from,"Время входа вышло, начните ещё раз");return}
    if(!quiet)err(e&&e.status?"Не получилось проверить вход":"Нет интернета, ждём связь");next()})}
 var oaT=0;addEventListener("pagehide",function(){clearTimeout(oaT)});addEventListener("pageshow",function(e){if(e.persisted&&CUR_KIND==="sign"){var o=NET.oaGet();if(o)check(o.from,false)}});
 /* человек раньше вошёл другим способом и завёл второй кабинет: собираем всё в один */
 function twoCabs(n){
  open("sign",head("Это ваш второй кабинет",n?"В нём "+plural(n,["тренировка","тренировки","тренировок"])+".":"Он открывается этим способом.","Кабинет")+'<div class="fine">Всё из него перейдёт в этот кабинет. Открыть его можно будет любым из ваших способов входа.</div><button class="btn" id="shG">Объединить</button><div class="err" id="shErr" role="alert"></div><button class="lnk" id="shX">Оставить как есть</button>');
  on("#shX",function(){NET.oaDrop();account()});
  on("#shG",function(){var b=this;b.disabled=true;err("");NET.api("oauth-check",{merge:true}).then(function(r){if(!r.token){account("Не получилось объединить");return}
   NET.use(HK());NET.cab().then(function(){account("Кабинеты объединены")},function(){account("Кабинеты объединены")})},function(e){if(e&&e.status===410){account("Время вышло, добавьте способ ещё раз");return}b.disabled=false;err("Нет связи. Повторите ещё раз")})})}
 function newCab(from){
  open("sign",head("Кабинета здесь нет","Возможно, вы входили другим способом.")+'<button class="btn" id="shG">Войти по-другому</button><button class="lnk" id="shN">Начать новый кабинет</button><div class="err" id="shErr" role="alert"></div>');
  on("#shG",function(){NET.oaDrop();signin(from)});
  on("#shN",function(){this.disabled=true;NET.api("oauth-check",{create:true}).then(function(r){if(r.token)signed(r,from);else signin(from)},function(){signin(from,"Не получилось. Попробуйте ещё раз")})})}
 function resume(){if(!HK()){setTimeout(resume,60);return}   /* оболочка ещё собирается */
  var o=NET.oaGet(),q=/[?&]login=1/.test(location.search);if(q)dropQuery();if(!o){if(q&&NET._state().acc)account("Вход выполнен");return}
  JK=o.code||"";AGR=true;NET.use(HK());if(q)waiting(o.from,o.provider,"");else check(o.from,true)}
 function poll(nonce,from,t0){clearTimeout(pollT);pollT=setTimeout(function(){
  if(CUR_KIND!=="sign")return;
  NET.api("tg-check",{nonce:nonce}).then(function(r){if(CUR_KIND!=="sign")return;if(r.status==="ok")signed(r,from);else if(Date.now()-t0<600000)poll(nonce,from,t0)},
   function(e){if(CUR_KIND!=="sign")return;if(e&&e.status===403){err("Номер в Telegram не совпал с введённым");return}if(e&&e.status===409){signin(from,"Этот аккаунт уже привязан к другому кабинету");return}if(e&&e.status===410){err("Время входа вышло. Начните заново");return}poll(nonce,from,t0)})},2000)}
 function signed(j,from){
  clearTimeout(oaT);if(from==="add"){account("Способ входа добавлен");return}
  open("sign",head(j.restored?"Возвращаем тренировки…":"Сохраняем кабинет…"));
  if(j.role==="coach"){var sy=obj(FS.get("sync"));sy.role="coach";sy.status="ok";FS.set("sync",sy);var pc=obj(FS.get("profile"));pc.coach={mode:"coach",code:"",name:""};if(!pc.created)pc.created=iso();if(!pc.name&&j.name)pc.name=j.name;FS.set("profile",pc)}
  NET.use(HK());go();
  /* связь оборвалась: пустой кабинет не показываем, даём повторить */
  function go(){NET.afterLogin(j).then(finish,function(){if(!j.restored){finish();return}
   open("sign",head("Нет связи","Кабинет найден, загрузка не закончилась.")+'<button class="btn" id="shR">Повторить</button>');on("#shR",function(){this.disabled=true;go()})})}
  function finish(){
   if(from==="join"){join(JK);return}
   var P=obj(FS.get("profile")),n=arr(FS.get("hist")).filter(function(h){return h&&h.pct!==0}).length;
   if(FS.get("ob")!==1&&!P.created&&!n){close();NET.init(HK());if(from!=="onb")try{landOpen()}catch(e){}return}   /* новый кабинет без истории: обычное начало */
   if(FS.get("ob")!==1){if(!P.created){P.created=iso();FS.set("profile",P)}FS.set("ob",1)}
   try{landClose(true)}catch(e){}build();setTimeout(function(){show("home");try{warm("home")}catch(e){}NET.init(HK())},60);
   var nm=String(P.name||"").trim().split(/\s+/)[0];
   open("sign",head(j.restored?"С возвращением"+(nm?", "+esc(nm):""):"Кабинет сохранён",j.restored?(n?plural(n,["тренировка","тренировки","тренировок"])+" на месте.":"Ваш кабинет открыт."):"Тренировки вернутся на любом телефоне.","Готово")+'<button class="btn" id="shX">Продолжить</button>');on("#shX",close)}}
 /* кабинет: способы входа, выход, удаление */
 function account(note){
  open("sign",head("Способы входа","","Кабинет")+'<div class="card rows" id="shW"></div><div class="err ok" id="shErr" role="status">'+esc(note||"")+'</div><div class="fine" id="shC"></div><button class="btn" id="shX">Готово</button><button class="lnk" id="shO">Выйти</button><button class="lnk" id="shD">Удалить кабинет</button>');
  on("#shX",close);on("#shO",leaveAcc);on("#shD",dropAcc);saved();NET.cab().then(saved,saved);
  Promise.all([NET.api("logins"),NET.api("methods")]).then(function(r){var l=r[0],m=r[1],w=$("#shW");if(!w)return;
   w.innerHTML=["yandex","vk"].filter(function(k){return l[k]||m[k]}).map(function(k){return '<div class="rw"><span>'+PN[k]+'</span>'+(l[k]?'<em>Подключён</em>':'<button class="a" data-add="'+k+'">Добавить</button>')+'</div>'}).join("")+(l.phone?'<div class="rw"><span>Телефон</span><em>'+esc(l.phone)+'</em></div>':"");
   [].forEach.call(w.querySelectorAll("[data-add]"),function(b){b.onclick=function(){signin("add")}})},function(){var w=$("#shW");if(w)w.innerHTML='<div class="rw"><span>Нет связи с сервером</span></div>'})}
 /* что лежит в кабинете и когда сохранено */
 function saved(){var e=$("#shC");if(!e)return;var i=NET.cabInfo();if(!i)return;if(!i.t){e.textContent=i.err?"Пока не сохранено: нет связи с сервером":"Сохраняем…";return}
  var n=i.n,a=[];if(n.hist)a.push(plural(n.hist,["тренировка","тренировки","тренировок"]));if(n.prog)a.push(plural(n.prog,["программа","программы","программ"]));if(n.meas)a.push(plural(n.meas,["замер","замера","замеров"]));if(n.lcl)a.push(plural(n.lcl,["клиент","клиента","клиентов"]));
  var d=new Date(i.t),t=("0"+d.getHours()).slice(-2)+":"+("0"+d.getMinutes()).slice(-2),day=d.toDateString()===new Date().toDateString()?"сегодня":("0"+d.getDate()).slice(-2)+"."+("0"+(d.getMonth()+1)).slice(-2);
  e.textContent=(a.length?"В кабинете: "+a.join(", ")+". ":"")+(i.wait?"Есть изменения, которые ещё не отправлены.":"Сохранено "+day+" в "+t+".")}
 function leaveAcc(){
  open("sign",head("Выйти из кабинета?","Ваши данные сохранены в кабинете.","Кабинет")+'<div class="fine">Войдите на любом телефоне, и всё вернётся. Фото хранятся только на этом телефоне и появятся, когда вы войдёте здесь снова.</div><button class="btn" id="shG">Выйти на этом телефоне</button><button class="btn sec" id="shA">Выйти на всех устройствах</button><div class="err" id="shErr" role="alert"></div><button class="lnk" id="shX">Отмена</button>');
  var run=function(all,force){err("");[].forEach.call(BOX.querySelectorAll("button"),function(b){b.disabled=true});
   NET.logout(all,force).then(gone,function(e){leaveAcc();err(e&&e.message==="unsent"?"Не всё отправлено в кабинет. Дождитесь интернета и повторите":e&&e.message==="nostash"?"На телефоне мало места: сначала сделайте копию в «Профиле»":"Нет связи. Повторите, когда появится интернет")})};
  on("#shX",function(){account()});on("#shG",function(){run(false)});on("#shA",function(){run(true)})}
 function dropAcc(){
  open("sign",head("Удалить кабинет?","Вернуть данные будет нельзя.","Кабинет")+'<div class="fine">Тренировки, программы, вес, замеры, питание, анкета и способы входа удалятся с сервера и с этого телефона. Тренер потеряет доступ.</div><button class="btn red" id="shG">Удалить навсегда</button><div class="err" id="shErr" role="alert"></div><button class="lnk" id="shX">Отмена</button>');
  on("#shX",function(){account()});on("#shG",function(){var b=this;b.disabled=true;NET.dropAccount().then(gone,function(){b.disabled=false;err("Нет связи. Повторите позже")})})}
 function gone(){close();build();setTimeout(function(){show("onb");try{landOpen()}catch(e){}NET.init(HK())},60)}

 /* ---------- после первой тренировки: мягко предложить заполнить данные ---------- */
 var GOAL=[["stroy","Подтянуть тело"],["force","Сила и выносливость"],["relief","Рельеф"],["start","Мягко начать"],["recover","Восстановиться"],["reg","Регулярность"]];
 function profileForm(){
  var P=obj(FS.get("profile")),F={sex:P.sex||"",goal:P.goal||"",lvl:+P.lvl||0,cau:arr(P.cau).slice()};
  function chips(id,list,sel){return '<div class="chips" id="'+id+'">'+list.map(function(x){return '<button class="chip'+(sel(x[0])?" on":"")+'" data-v="'+x[0]+'">'+x[1]+'</button>'}).join("")+'</div>'}
  open("form",'<div class="cap">Меньше минуты</div><h2>О вас</h2><label>Пол</label>'+chips("fSex",[["f","Женский"],["m","Мужской"]],function(v){return F.sex===v})+
   '<label for="fB">Дата рождения</label><input id="fB" type="date" max="'+iso()+'" value="'+esc(P.birth||"")+'"><div class="two"><div><label for="fH">Рост, см</label><input id="fH" inputmode="numeric" value="'+(P.h||"")+'"></div><div><label for="fW">Вес, кг</label><input id="fW" inputmode="decimal" value="'+(P.w||"")+'"></div></div>'+
   '<label>Цель</label>'+chips("fG",GOAL,function(v){return F.goal===v})+'<label>Опыт тренировок</label>'+chips("fL",[["1","До 3 месяцев"],["2","3 мес – год"],["3","Больше года"]],function(v){return F.lvl===+v})+
   '<label>Что учитывать</label>'+chips("fC",["Колени","Спина","Плечи","Шея","Сердце или давление"].map(function(c){return [c,c]}),function(v){return F.cau.indexOf(v)>=0})+
   '<button class="btn go" id="fOk">Сохранить</button><button class="lnk" id="shX">Позже</button>',true);
  [["#fSex","sex"],["#fG","goal"],["#fL","lvl"]].forEach(function(a){$(a[0]).onclick=function(e){var b=e.target.closest("[data-v]");if(!b)return;F[a[1]]=a[1]==="lvl"?+b.dataset.v:b.dataset.v;[].forEach.call(this.children,function(c){c.classList.toggle("on",c===b)})}});
  $("#fC").onclick=function(e){var b=e.target.closest("[data-v]");if(!b)return;var i=F.cau.indexOf(b.dataset.v);if(i<0)F.cau.push(b.dataset.v);else F.cau.splice(i,1);b.classList.toggle("on",i<0)};
  on("#shX",close);
  on("#fOk",function(){var Q=obj(FS.get("profile")),h=Math.round(+$("#fH").value),w=Math.round(+String($("#fW").value).replace(",",".")*10)/10,b=$("#fB").value;
   if(F.sex)Q.sex=F.sex;if(F.goal)Q.goal=F.goal;if(F.lvl)Q.lvl=F.lvl;if(b)Q.birth=b;if(h>=100&&h<=250)Q.h=h;Q.cau=F.cau;var cx=SH().keys&&SH().keys({cau:F.cau});if(cx)Q.cx=cx;
   if(w>20&&w<400){Q.w=w;var wt=arr(FS.get("wt")).filter(function(x){return x&&x.d!==iso()});wt.push({d:iso(),v:w});wt.sort(function(a,c){return a.d<c.d?-1:1});FS.set("wt",wt);bc("wt");NET.onStore("wt")}
   FS.set("profile",Q);bc("profile");NET.onStore("profile");joinFlag({done:1});
   open("form",'<div class="cap">Спасибо</div><h2>Данные сохранены</h2><p>Нагрузка и рекорды будут считаться точнее, тренер увидит ваш профиль.</p><button class="btn" id="shS">Сохранить кабинет</button><button class="lnk" id="shX">Позже</button>',true);
   on("#shS",function(){signin("after")});on("#shX",close)})}
 function joinFlag(o){var f=null;try{f=JSON.parse(ls("forma.join")||"null")}catch(e){}if(!f)return null;if(o){for(var k in o)f[k]=o[k];ls("forma.join",JSON.stringify(f))}return f}
 function maybeAsk(){
  if(BOX||document.getElementById("mdOv")||document.querySelector("#fsOv.on"))return;var f=joinFlag();   /* не поверх медали и итогов */if(!f||f.done||f.asked>=2)return;
  if(!SH().cur||SH().cur()!=="home"||FS.get("live"))return;
  var P=obj(FS.get("profile"));if(P.h&&P.w){joinFlag({done:1});return}
  var n=arr(FS.get("hist")).filter(function(h){return h&&h.pct!==0}).length;if(n<1||n<=(f.seenN||0))return;
  joinFlag({asked:(f.asked||0)+1,seenN:n});
  open("form",'<div class="cap">Первая тренировка позади</div><h2>Заполните данные о себе</h2><p>Для более точной нагрузки, техники и заботы о здоровье. Это займёт не больше минуты.</p><button class="btn go" id="shY">Заполнить</button><button class="lnk" id="shX">Позже</button>',true);
  on("#shY",profileForm);on("#shX",close)}
 setInterval(function(){try{maybeAsk()}catch(e){}},2500);

 return {leave:leaveAcc,invite:invite,join:join,signin:signin,resume:resume,account:account,syncInvites:syncInvites,profileForm:profileForm,codeFrom:codeFrom,
  pending:function(){try{var k=new URLSearchParams(location.search).get("k");return k?codeFrom("?k="+k):codeFrom(location.search)}catch(e){return ""}}};
})();
