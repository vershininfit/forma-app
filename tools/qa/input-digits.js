// Быстрый ввод двузначных чисел касанием: теряются ли цифры, и сколько вызовов select() на одно касание
const {chromium}=require('playwright');const fs=require('fs');
const CPU=+(process.argv[2]||1);
(async()=>{const st=JSON.parse(fs.readFileSync('state-base.json'));const b=await chromium.launch();
const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'ru-RU',timezoneId:'Europe/Moscow'});
await ctx.addInitScript(st=>{if(!sessionStorage.getItem('__s')){for(const k in st)localStorage.setItem(k,st[k]);sessionStorage.setItem('__s','1')}
 window.__sel=0;const S=HTMLInputElement.prototype.select;HTMLInputElement.prototype.select=function(){window.__sel++;const t=performance.now();const r=S.call(this);window.__selT=(window.__selT||0)+performance.now()-t;return r}},st);
await require('./lib').shift(ctx);const p=await ctx.newPage();await p.goto('http://127.0.0.1:8765/',{waitUntil:'load'});await p.waitForTimeout(2500);
const af=async()=>{const h=await p.$('iframe.on');return h?await h.contentFrame():p.mainFrame()};
let f=await af();await f.locator('button.go',{hasText:'Начать'}).first().click();await p.waitForTimeout(2500);f=await af();
const cdp=await ctx.newCDPSession(p);await cdp.send('Emulation.setCPUThrottlingRate',{rate:CPU});
const cells=f.locator('input.cell[data-k="v"]').locator('visible=true');const n=Math.min(await cells.count(),6);let bad=0;const res=[];
for(let k=0;k<n;k++){const c=cells.nth(k);const bb=await c.boundingBox();const s0=await f.evaluate(()=>window.__sel);
 await p.touchscreen.tap(bb.x+bb.width/2,bb.y+bb.height/2);await p.waitForTimeout(90);
 await p.keyboard.press('1');await p.waitForTimeout(90);await p.keyboard.press('2');await p.waitForTimeout(400);
 const v=await c.inputValue();const s1=await f.evaluate(()=>window.__sel);res.push(v+' (select×'+(s1-s0)+')');if(v!=='12')bad++;}
const tsel=await f.evaluate(()=>Math.round(window.__selT||0));
console.log('CPU×'+CPU,'значения:',res.join(', '),'| неверных',bad,'из',n,'| время в select()',tsel,'мс');await b.close();})();
