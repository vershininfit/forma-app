/* Экран оплаты Forma. Пока банк не подключён, работает только в тестовом режиме:
   открыть приложение с ?paytest=1 (выключить: ?paytest=0). Деньги не списываются и доступ не открывается.
   Доступ после настоящей оплаты должен открывать только сервер по уведомлению банка. */
(function(){
var on=false;
try{var q=new URLSearchParams(location.search).get("paytest");if(q==="1")localStorage.setItem("forma.paytest","1");if(q==="0")localStorage.removeItem("forma.paytest");on=localStorage.getItem("forma.paytest")==="1"}catch(e){}
var CSS='#fpay{position:fixed;inset:0;z-index:2147483000;background:#fff;color:#17171A;font:400 15px/1.4 Onest,system-ui,sans-serif;overflow-y:auto;display:flex;flex-direction:column;align-items:center;justify-content:safe center;padding:calc(24px + env(safe-area-inset-top,0px)) 24px calc(24px + env(safe-area-inset-bottom,0px));box-sizing:border-box;text-align:center}'
+'#fpay *{box-sizing:border-box;margin:0}#fpay .in{width:100%;max-width:340px;display:flex;flex-direction:column;gap:8px}'
+'#fpay h2{font:400 17px/1.3 Onest,system-ui,sans-serif}#fpay .m{font-size:13px;color:#6A6A75}'
+'#fpay .pr{font:400 28px/1.2 "Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;margin:4px 0 12px}'
+'#fpay button{font:400 15px Onest,system-ui,sans-serif;width:100%;height:48px;flex:none;border:0;border-radius:99px;cursor:pointer;color:#17171A;background:none}'
+'#fpay button:active{transform:scale(.97)}'
+'#fpay .tp{background:#FFDD2D;color:#000}#fpay .sb{background:#21A038;color:#fff}#fpay .sbp{background:#1D1346;color:#fff}#fpay .cd{background:#fff;box-shadow:inset 0 0 0 1.5px rgba(23,23,26,.5)}'
+'#fpay .x{height:40px;font-size:13px;color:#6A6A75}#fpay .off{opacity:.45}'
+'#fpay label{display:flex;gap:10px;align-items:center;text-align:left;font-size:13px;min-height:48px;cursor:pointer}#fpay input{width:22px;height:22px;flex:none;accent-color:#9A1862}#fpay label.need{color:#9A1862}';
var box=null,tm=0;
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function rub(n){return String(n).replace(/\B(?=(\d{3})+$)/g,"\u00a0")+"\u00a0₽"}
function close(){clearTimeout(tm);if(box){box.remove();box=null}}
/* o: {title, sub, price, monthly} */
function open(o){if(!on||!o||!(o.price>0))return false;close();
 if(!document.getElementById("fpayCss")){var st=document.createElement("style");st.id="fpayCss";st.textContent=CSS;document.head.appendChild(st)}
 box=document.createElement("div");box.id="fpay";box.setAttribute("role","dialog");box.setAttribute("aria-modal","true");box.setAttribute("aria-label","Оплата");
 var price=rub(o.price)+(o.monthly?" в месяц":""),busy=false,agree=!o.monthly;
 function methods(){box.innerHTML='<div class="in"><p class="m">Тестовый режим, деньги не списываются</p><h2>'+esc(o.title)+'</h2>'+(o.sub?'<p class="m">'+esc(o.sub)+'</p>':'')+'<p class="pr">'+price+'</p>'
  +(o.monthly?'<label><input type="checkbox" id="fpOk"'+(agree?" checked":"")+'><span>Согласен на автоматическое списание '+price+' до отмены подписки</span></label>':'')
  +[["tp","T-Pay"],["sb","SberPay"],["sbp","СБП"],["cd","Картой"]].map(function(m){return '<button class="'+m[0]+(agree?"":" off")+'" data-m="'+m[1]+'">'+m[1]+'</button>'}).join("")
  +'<button class="x" data-x>Отмена</button></div>';
  var c=box.querySelector("#fpOk");if(c)c.onchange=function(){agree=c.checked;[].forEach.call(box.querySelectorAll("[data-m]"),function(b){b.classList.toggle("off",!agree)});box.querySelector("label").classList.remove("need")}}
 box.onclick=function(e){var b=e.target.closest("button");if(!b)return;if(b.hasAttribute("data-x")){close();return}
  var m=b.getAttribute("data-m");if(!m||busy)return;if(!agree){box.querySelector("label").classList.add("need");return}
  busy=true;box.innerHTML='<div class="in"><h2>Проверяем оплату</h2><p class="m">'+esc(m)+'</p></div>';
  tm=setTimeout(function(){box.innerHTML='<div class="in"><h2>Тест пройден</h2><p class="m">Деньги не списаны, доступ не открыт. Настоящая оплата заработает после подключения банка.</p><p class="pr">'+price+'</p><button class="cd" data-x>Готово</button></div>'},1200)};
 methods();document.body.appendChild(box);return true}
window.FormaPay={on:on,open:open,close:close};
})();
