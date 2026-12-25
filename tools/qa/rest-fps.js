const {chromium}=require('playwright');const fs=require('fs');
const PORT=process.argv[2]||'8765',CPU=+(process.argv[3]||1);
(async()=>{const st=JSON.parse(fs.readFileSync('state-base.json'));const b=await chromium.launch();
const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'ru-RU'});
await ctx.addInitScript(st=>{if(window===top&&!sessionStorage.getItem('__s')){for(const k in st)localStorage.setItem(k,st[k]);sessionStorage.setItem('__s','1')}},st);
await require('./lib').shift(ctx);const p=await ctx.newPage();await p.goto('http://127.0.0.1:'+PORT+'/',{waitUntil:'load'});await p.waitForTimeout(2500);
const af=async()=>{const h=await p.$('iframe.on');return h?await h.contentFrame():p.mainFrame()};
let f=await af();await f.locator('button.go',{hasText:'Начать'}).first().click();await p.waitForTimeout(2500);f=await af();
const cdp=await ctx.newCDPSession(p);await cdp.send('Emulation.setCPUThrottlingRate',{rate:CPU});
const marks=[];for(let k=0;k<5;k++){marks.push(await f.evaluate(async()=>{const r=document.querySelector('#sLive .lrow:not(.done)');const t=performance.now();r.querySelector('.dnb').click();const t1=performance.now();await new Promise(x=>requestAnimationFrame(()=>requestAnimationFrame(x)));return [Math.round(t1-t),Math.round(performance.now()-t)]}));await p.waitForTimeout(800)}
// FPS во время отсчёта отдыха (2 с)
const fr=await f.evaluate(async()=>{const a=[];let l=performance.now();await new Promise(r=>{let n=0;function s(t){a.push(t-l);l=t;if(++n<120)requestAnimationFrame(s);else r()}requestAnimationFrame(s)});a.sort((x,y)=>x-y);return {p50:a[60].toFixed(1),p95:a[114].toFixed(1),max:a[119].toFixed(1)}});
console.log('CPU×'+CPU,'отметка подхода [обработчик мс, до кадра мс]:',JSON.stringify(marks),'| кадр во время отдыха мс',JSON.stringify(fr));await b.close();})();
