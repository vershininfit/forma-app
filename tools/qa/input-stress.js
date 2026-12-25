// Стресс ввода повторов/веса: текущая тренировка или конструктор. node stress.js live|constr [N] [cpu]
const {chromium}=require('playwright');const fs=require('fs');
const MODE=process.argv[2]||'live',N=+(process.argv[3]||60),CPU=+(process.argv[4]||4),PORT=process.argv[5]||'8765';
(async()=>{const st=JSON.parse(fs.readFileSync(MODE==='con2'?'state-con.json':'state-base.json'));const b=await chromium.launch();
const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'ru-RU',timezoneId:'Europe/Moscow'});
await ctx.addInitScript(st=>{if(!sessionStorage.getItem('__s')){for(const k in st)localStorage.setItem(k,st[k]);sessionStorage.setItem('__s','1')}
 window.__lt=[];try{new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__lt.push([Math.round(e.startTime),Math.round(e.duration)]))).observe({type:'longtask'})}catch(e){}
 // счётчики записи в хранилище, таймеров и обработчиков
 window.__ls={n:0,bytes:0};const si=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){window.__ls.n++;window.__ls.bytes+=String(v).length;return si.call(this,k,v)};
 window.__tm={i:0,t:0};const SI=window.setInterval,ST=window.setTimeout;window.setInterval=function(){window.__tm.i++;return SI.apply(this,arguments)};
 window.__ev=0;const AEL=EventTarget.prototype.addEventListener;EventTarget.prototype.addEventListener=function(){window.__ev++;return AEL.apply(this,arguments)};
},st);
await require('./lib').shift(ctx);const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message.slice(0,200)));p.on('console',m=>{if(m.type()==='error')errs.push('C:'+m.text().slice(0,200))});
await p.goto('http://127.0.0.1:'+PORT+'/',{waitUntil:'load'});await p.waitForTimeout(2500);
const af=async()=>{const h=await p.$('iframe.on');return h?await h.contentFrame():p.mainFrame()};
let f=await af();
if(MODE==='live'){await f.locator('button.go',{hasText:'Начать'}).first().click();await p.waitForTimeout(2500);}
else if(MODE==='con2'){await f.locator('button.tab[aria-label="Тренировки"]').click();await p.waitForTimeout(2000);f=await af();}
else{await f.locator('button.tab[aria-label="Тренировки"]').click();await p.waitForTimeout(1200);f=await af();await f.click('#fab');await p.waitForTimeout(700);
 await f.getByText('Новая тренировка',{exact:true}).locator('visible=true').first().click();await p.waitForTimeout(900);
 await f.locator('input.fld').locator('visible=true').first().fill('Стресс');await f.click('#dOk');await p.waitForTimeout(2000);
 for(const q of ['румын','присед','жим лёжа']){await f.getByText('Найти упражнение').locator('visible=true').first().click().catch(()=>{});await p.waitForTimeout(700);await p.keyboard.type(q,{delay:30});await p.waitForTimeout(900);
  const it=f.locator('.sr,button,li').filter({hasText:new RegExp(q.split(' ')[0],'i')}).locator('visible=true');if(await it.count())await it.first().click();await p.waitForTimeout(900);await p.keyboard.press('Escape');await p.waitForTimeout(500);}
}
f=await af();await p.screenshot({path:`stress-${MODE}-start.png`});
const cdp=await ctx.newCDPSession(p);await cdp.send('Emulation.setCPUThrottlingRate',{rate:CPU});
const snap=async()=>{const fr=await af();return await fr.evaluate(()=>({nodes:document.getElementsByTagName('*').length,ls:{...(window.__ls||parent.__ls)},iv:(window.__tm||{}).i,ev:window.__ev,heap:performance.memory?Math.round(performance.memory.usedJSHeapSize/1e5)/10:0,lt:(window.__lt||[]).length}))};
const s0=await snap();const lat=[];
for(let k=0;k<N;k++){f=await af();
 const cells=f.locator((MODE==='con2'?'#sCon ':'')+'input.cell[data-k="v"]').locator('visible=true');const n=await cells.count();if(!n){console.log('нет ячеек на шаге',k);break}
 let c=cells.nth(k%n);
 if(MODE==='con2'){await c.evaluate(e=>e.scrollIntoView({block:'center'}));await p.waitForTimeout(250);const okHit=await c.evaluate(e=>{const r=e.getBoundingClientRect();const t=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return t===e});if(!okHit){lat.push(0);continue}}
 const t0=Date.now();
 try{await c.click({timeout:8000});await p.keyboard.press('Control+A');await p.keyboard.type(String(8+(k%10)),{delay:20});
  // время ответа: от последнего ввода до следующего кадра
  const r=await f.evaluate(()=>new Promise(res=>{const t=performance.now();requestAnimationFrame(()=>requestAnimationFrame(()=>res(performance.now()-t)))}));
  await p.keyboard.press(k%3===0?'Enter':'Tab');
  if(MODE==='live'&&k%4===3){const ok=f.locator('.chk,.sdone,[data-a="done"],button.ck').locator('visible=true');if(await ok.count())await ok.nth((k/4|0)%(await ok.count())).click({timeout:3000}).catch(()=>{})}
 }catch(e){lat.push(-1);console.log('ЗАВИС/ОШИБКА на шаге',k,e.message.split('\n')[0]);break}
 lat.push(Date.now()-t0);
 if(k%10===9){const s=await snap();console.log('шаг',k+1,'мс/ввод',Math.round(lat.slice(-10).reduce((a,b)=>a+b,0)/10),JSON.stringify(s))}
}
await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
const s1=await snap();const lts=await (await af()).evaluate(()=>window.__lt||[]);
console.log('ИТОГ',MODE,'вводов',lat.length,'среднее мс',Math.round(lat.reduce((a,b)=>a+b,0)/lat.length),'макс',Math.max(...lat),'первые10',Math.round(lat.slice(0,10).reduce((a,b)=>a+b,0)/10),'последние10',Math.round(lat.slice(-10).reduce((a,b)=>a+b,0)/10));
console.log('старт',JSON.stringify(s0),'\nконец',JSON.stringify(s1));console.log('long tasks',lts.length,'макс',Math.max(0,...lts.map(x=>x[1])),'>200мс',lts.filter(x=>x[1]>200).length);
console.log('ошибки',errs);await p.screenshot({path:`stress-${MODE}-end.png`});await b.close();})();
