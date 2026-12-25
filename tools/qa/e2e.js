// node e2e.js (нужен state-base.json). Сквозная: Главная «Начать» -> подходы по одному -> Завершить -> Готово; один hist, live пуст
const {open,active}=require('./lib');const fs=require('fs');
(async()=>{const st=JSON.parse(fs.readFileSync('state-base.json'));const {b,p,log}=await open({state:st});const dl=[];p.on('dialog',d=>{dl.push(d.message());d.dismiss()});
const G=()=>p.evaluate(()=>({h:JSON.parse(localStorage['forma.hist']||'[]'),l:localStorage['forma.live']}));
const b0=await G();console.log('до: hist',b0.h.length,'live',String(b0.l).slice(0,40));
let f=await active(p);await f.locator('button.go',{hasText:'Начать'}).first().click();await p.waitForTimeout(2500);f=await active(p);
await p.screenshot({path:'e1.png'});const m=await G();console.log('после Начать: live',String(m.l).slice(0,80));
for(let i=0;i<3;i++){await f.locator('.dnb').locator('visible=true').nth(i).click();await p.waitForTimeout(700)}await f.click('#lAll');await p.waitForTimeout(1500);await p.screenshot({path:'e2.png'});
await f.getByText(/^Завершить/).locator('visible=true').first().click();await p.waitForTimeout(2500);await p.screenshot({path:'e3.png'});f=await active(p);
for(let i=0;i<3;i++){const g=f.getByText('Готово',{exact:true}).locator('visible=true').last();if(await g.count()){await g.click().catch(()=>{});await p.waitForTimeout(3500);break}await p.waitForTimeout(1500)}
await p.waitForTimeout(3000);await p.screenshot({path:'e4.png'});const a=await G();console.log('после: hist',a.h.length,'live',a.l,JSON.stringify(a.h[0]).slice(0,400));
fs.writeFileSync('state-done.json',JSON.stringify(await p.evaluate(()=>({...localStorage}))));
const ok=a.h.length===b0.h.length+1&&(!a.l||a.l==='null')&&!log.length&&!dl.length;console.log(ok?'PASS':'FAIL','LOG',log,'DIALOG',dl);if(!ok)process.exitCode=1;await b.close()})().catch(e=>{console.error(e);process.exit(1)});
