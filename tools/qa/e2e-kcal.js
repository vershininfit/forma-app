// Сквозная проверка расчёта ккал: «забытая» тренировка, полная тренировка, пересчёт старой истории.
const {chromium}=require('playwright');const fs=require('fs');
const base=JSON.parse(fs.readFileSync(process.env.STATE||'/root/qa-run/state-live.json'));
const res=[];const ok=(t,c,x)=>{res.push(c);console.log((c?'  ✓ ':'  ✗ ')+t+(x?' — '+x:''))};
async function run(label,mut){const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'ru-RU',timezoneId:'Europe/Moscow',serviceWorkers:'block'});
 const st={...base};mut(st);await ctx.addInitScript(s=>{if(!sessionStorage.getItem('__s')){for(const k in s)localStorage.setItem(k,s[k]);sessionStorage.setItem('__s','1')}},st);
 await require('./lib').shift(ctx);const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));await p.goto('http://127.0.0.1:8765/');await p.waitForTimeout(3500);
 return {b,p,errs}}
async function finish(p){console.log('    live:',await p.evaluate(()=>{const l=JSON.parse(localStorage.getItem('forma.live')||'null');return l&&{t0:new Date(l.t0).toISOString(),p:l.paused,pAt:l.pAt,pSum:l.pSum,now:new Date().toISOString()}}));await p.evaluate(()=>window.__forma.show('work'));await p.waitForTimeout(800);
 const f=await (await p.$('iframe[title="work"]')).contentFrame();
 if(!(await f.locator('#fDone').isVisible().catch(()=>false))){await p.evaluate(()=>{const c=document.getElementById('lvCap');if(c)c.click()});await p.waitForTimeout(1200)}
 await p.evaluate(()=>{const c=document.getElementById('mdOk');for(let i=0;i<9&&document.querySelector('#mdOv.on');i++)c&&c.click()});await p.waitForTimeout(700);await f.locator('#fDone').click();await p.waitForTimeout(1500);const sk=await f.locator('#sum .stats').first().innerText().catch(()=>'');console.log('    итог:',sk.replace(/\n/g,' '));await p.evaluate(()=>{const c=document.getElementById('mdOk');for(let i=0;i<9&&document.querySelector('#mdOv.on');i++)c&&c.click()});await p.waitForTimeout(700);await f.locator('#sOk').click();await p.waitForTimeout(2000);
 const h=await p.evaluate(()=>JSON.parse(localStorage.getItem('forma.hist')||'[]'));return h[h.length-1]}
(async()=>{
 const lv0=JSON.parse(base['forma.live']);
 // 1. забыл выключить: 3 часа, отмечен один подход
 {const {b,p,errs}=await run('forgot',st=>{const lv=JSON.parse(st['forma.live']);lv.t0=Date.now()-3*3600e3;lv.pSum=0;lv.paused=false;lv.last=Date.now();lv.ex.forEach((x,i)=>x.sets.forEach((s,k)=>s.done=i===0&&k===0));st['forma.live']=JSON.stringify(lv)});
  const e=await finish(p);ok('Забыл выключить: таймер 3 ч, 1 подход',e&&e.kcal>0&&e.kcal<25&&e.kv===3,'ккал '+(e&&e.kcal)+', время '+(e&&Math.round(e.sec/60))+' мин, старая формула дала бы ≈ '+Math.round((3.5+.2*6)*64*3/10)*10);if(errs.length)console.log(errs);await b.close()}
 // 2. та же полная тренировка за 40 мин и за 4 ч — одинаково
 let k40,k240;
 for(const [min,set] of [[40,v=>k40=v],[240,v=>k240=v]]){const {b,p}=await run('full'+min,st=>{const lv=JSON.parse(st['forma.live']);lv.t0=Date.now()-min*60e3;lv.pSum=0;lv.paused=false;lv.last=Date.now();lv.ex.forEach(x=>x.sets.forEach(s=>s.done=true));st['forma.live']=JSON.stringify(lv)});
  const e=await finish(p);set(e);await b.close()}
 ok('Полная тренировка: 40 мин и 4 ч дают одни активные ккал',k40.kcal===k240.kcal&&k40.kcal>20,'40 мин: '+k40.kcal+' (полн '+k40.kcalT+', sec '+k40.sec+'), 4 ч: '+k240.kcal+' (полн '+k240.kcalT+')');
 ok('Полные ккал за 4 ч не растут от простоя',k240.kcalT-k40.kcalT<5);
 // 3. пересчёт старой истории
 {const {b,p,errs}=await run('mig',st=>{const lv=JSON.parse(st['forma.live']);const ex=lv.ex.map(x=>({id:x.id,mode:x.mode,eff:6,sets:x.sets.map(s=>({v:s.v,w:s.w,t:s.t,rest:s.rest,done:true}))}));
   st['forma.hist']=JSON.stringify([{d:'2026-12-01',k:'a',wn:'Старая',t:'19:00',sec:4*3600,kcal:1500,pct:100,ex},{d:'2026-12-02',k:'b',wn:'Без подходов',t:'19:00',sec:3600,kcal:300,pct:100}]);delete st['forma.live']});
  await p.evaluate(()=>window.__forma.show('work'));await p.waitForTimeout(3000);
  const h=await p.evaluate(()=>JSON.parse(localStorage.getItem('forma.hist')));
  ok('Старая история пересчитана (было 1500 за «4 часа»)',h[0].kv===3&&h[0].kcal<300&&h[0].kcal0===1500,'стало '+h[0].kcal);
  ok('Запись без подходов не тронута',h[1].kcal===300&&!h[1].kv);if(errs.length)console.log(errs);await b.close()}
 console.log('\nИтого: '+res.filter(Boolean).length+' из '+res.length);process.exit(res.every(Boolean)?0:1)})();
