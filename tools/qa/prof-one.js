/* «Профиль» на одном экране: без прокрутки, шторки открываются, показатели ведут к расчётам.
   Запуск: node prof-one.js state-tr.json (тренер) | state-base.json (клиент) */
const L=require('./lib.js'),fs=require('fs');let bad=0;const ok=(c,t)=>{if(!c)bad++;console.log((c?'PASS ':'FAIL ')+t)};
(async()=>{const sf=process.argv[2]||'state-tr.json',coach=/tr/.test(sf),W=+(process.argv[3]||390),H=+(process.argv[4]||844);const st=JSON.parse(fs.readFileSync(sf));
const {b,p,log}=await L.open({state:st,vp:{width:W,height:H}});const tag=`po-${coach?'t':'c'}-${W}`;
const prof=async()=>{const f=await L.active(p);await f.evaluate(()=>[...document.querySelectorAll('.tabbar .tab')].pop().click());await p.waitForTimeout(1000);return L.active(p)};
let f=await prof();
const fit=await f.evaluate(()=>{const s=document.querySelector('#scroll');return s.scrollHeight<=s.clientHeight});ok(fit,'помещается без прокрутки');
const tap=async(f,sel)=>{await f.locator(sel).tap();await p.waitForTimeout(750)};
const sheet=f=>f.evaluate(()=>{const s=document.querySelector('.sheet.on');return s&&s.id});
const row=await f.evaluate(()=>[...document.querySelectorAll('#scroll .p-ah')].filter(e=>e.offsetHeight).map(e=>e.querySelector('h4').textContent.trim()));console.log(row);
for(const [sel,id] of [['#meH','shMe'],['.p-t[data-calc=bmi]','shBmi'],['#setH','shSet'],['#coachH','shCoach']]){await tap(f,sel);ok(await sheet(f)===id,sel+' → '+id);await p.screenshot({path:`${tag}-${id}.png`});await tap(f,'.sheet.on .psh-x');ok(!(await sheet(f)),'«Готово» закрывает '+id)}
/* правка роста в портрете */
await tap(f,'#meH');await f.locator('#mH').locator('xpath=..').locator('button[data-d="1"]').click();await f.locator('#mH').locator('xpath=..').locator('button[data-d="1"]').click();await p.waitForTimeout(500);ok(await f.evaluate(()=>FS.get('profile').h===170&&/170 см/.test(document.querySelector('#cSum').innerText)),'рост сохраняется и виден в анкете');
await f.locator('#mName').fill('Анна');await p.waitForTimeout(400);ok(await f.evaluate(()=>document.querySelector('#mName').value==='Анна'),'ввод имени не сбивается');await f.locator('#mName').blur();
await tap(f,'#mRx');ok(await sheet(f)==='shRx','ограничения открываются');await tap(f,'#rxOk');ok(await sheet(f)==='shMe','после ограничений назад в портрет');await tap(f,'.sheet.on .psh-x');
/* настройки */
await tap(f,'#setH');await tap(f,'#sndB');ok(await f.evaluate(()=>FS.get('set').snd===false),'сигнал выключается');await tap(f,'#sndB');
await tap(f,'#remH');ok(await f.evaluate(()=>document.querySelector('#cRem').classList.contains('open')&&document.querySelector('#rmW .ind').offsetWidth>20),'напоминания раскрываются');await p.screenshot({path:`${tag}-rem.png`});await tap(f,'#remH');
await tap(f,'#dataH');await p.screenshot({path:`${tag}-data.png`});await f.locator('#dWipe').scrollIntoViewIfNeeded();await tap(f,'#dWipe');ok(await sheet(f)==='shWipe','стирание спрашивает');await tap(f,'#wipeNo');ok(await sheet(f)==='shSet','«Оставить» возвращает в настройки');await tap(f,'.sheet.on .psh-x');
/* расчёты */
for(const [k,i] of [['cal',0],['fat',1]]){await tap(f,`.p-t[data-calc=${k}]`);await p.waitForTimeout(3000);const n=await L.active(p);const r=await n.evaluate(i=>{const c=document.querySelector('#calcCard'+i);if(!c)return null;const q=c.getBoundingClientRect();return {open:c.classList.contains('open'),other:document.querySelector('#calcCard'+(1-i)).classList.contains('open'),top:Math.round(q.top),on:document.querySelector('#pNorm').classList.contains('on')}},i);console.log(k,JSON.stringify(r));ok(r&&r.open&&!r.other&&r.on&&r.top>0&&r.top<H*.6,k+' → нужный калькулятор');await p.screenshot({path:`${tag}-${k}.png`});f=await prof()}
/* переход с раздела другой вкладки */
await p.evaluate(()=>window.postMessage({f:'forma',from:'home',t:'tab',to:'prof',sec:'data'},'*'));await p.waitForTimeout(900);f=await L.active(p);ok(await sheet(f)==='shSet'&&await f.evaluate(()=>document.querySelector('#cData').classList.contains('open')),'уведомление о копии ведёт в «Данные»');
ok(!log.length,'ошибок нет '+JSON.stringify(log.slice(0,3)));await b.close();console.log(bad?'ИТОГ: FAIL '+bad:'ИТОГ: PASS');process.exit(bad?1:0)})().catch(e=>{console.error(e);process.exit(1)})
