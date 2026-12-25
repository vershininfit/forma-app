// капсула отдыха: «Таблица» и «Фокус». node tools/qa/rest-capsule.js state.json папка_снимков
const {open,active}=require('./lib');const fs=require('fs');const out=process.argv[3]||'.';
(async()=>{let bad=0;const ok=(n,c,x='')=>{if(!c)bad++;console.log((c?'PASS ':'FAIL ')+n+' '+x)};
for(const [w,h] of [[390,844],[360,640],[320,568]]){const {b,p}=await open({state:JSON.parse(fs.readFileSync(process.argv[2]))});await p.setViewportSize({width:w,height:h});const errs=[];p.on('pageerror',e=>errs.push(e.message));let f=await active(p);const W=ms=>p.waitForTimeout(ms);
await f.locator('button.tab[aria-label="Тренировки"]').first().click();await W(1200);f=await active(p);await f.getByText('Ваши первые тренировки').first().click();await W(900);await f.getByText('Кор: основа').locator('visible=true').first().click();await W(1500);await f.locator('#cGo').click();await W(1800);f=await active(p);
const S=n=>p.screenshot({path:`${out}/rc-${w}-${n}.png`}),T=s=>f.locator(s).textContent(),cls=s=>f.evaluate(s=>document.querySelector(s).className,s),box=s=>f.evaluate(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.left,r.top,r.right,r.bottom].map(Math.round)},s),sec=t=>{const a=t.split(':');return +a[0]*60+ +a[1]};
ok(w+' покой',(await T('#rVt'))==='1:00');await S('t0');
await f.locator('#scLive .dnb').first().click();await W(1300);ok(w+' отметка запускает отдых',/run/.test(await cls('#rt'))&&sec(await T('#rVt'))<60);await S('t1');
const c=await box('#rt'),tb=await box('#tabbar');ok(w+' капсула над меню, по центру',c[3]<=tb[1]&&Math.abs((c[0]+c[2])/2-w/2)<=1,c+' | '+tb);
await f.locator('#rP').click();await W(80);ok(w+' +15',sec(await T('#rVt'))>60);await f.locator('#rM').click();
await f.locator('#rV').click();const a=await T('#rVt');await W(1300);ok(w+' пауза',a===await T('#rVt')&&(await T('#rM'))==='Сброс');await S('t2');
await f.locator('#rM').click();await W(100);ok(w+' сброс',(await T('#rVt'))==='1:00'&&!/run|paused/.test(await cls('#rt')));
await f.locator('#scLive .dnb').nth(1).click();await W(700);
// переезд в Фокус
await f.locator('#lMode button').nth(1).click();const y=[];for(let i=0;i<6;i++){y.push((await box('#fkR'))[1]);await W(110)}await W(500);const fk=await box('#fkR'),sh=await box('#fkP');ok(w+' Фокус: над шторкой, отсчёт идёт',sh[1]-fk[3]>=8&&sh[1]-fk[3]<=20&&/on/.test(await cls('#fkR'))&&/run/.test(await cls('#fkR')),fk+' | '+sh+' путь '+y);await S('f1');
await f.locator('.fkg').first().click();await W(700);const s2=await box('#fkP'),c2=await box('#fkR');ok(w+' уровень 2',s2[1]-c2[3]>=8&&s2[1]-c2[3]<=20);await S('f2');
await f.locator('.fkg').first().click();await W(700);const c3=await box('#fkR'),bt=await box('.fkbot button');ok(w+' уровень 3 над кнопками',bt[1]-c3[3]>=6&&bt[1]-c3[3]<=20,c3+' | '+bt);await S('f3');
// свайп шторки настоящими касаниями
const cd=await p.context().newCDPSession(p),g=await box('.fkg');const touch=(t,yy)=>cd.send('Input.dispatchTouchEvent',{type:t,touchPoints:t==='touchEnd'?[]:[{x:w/2,y:yy}]});await touch('touchStart',g[1]+1);const tr=[];const span=(h-g[1])-(h-s2[1]);for(let i=1;i<=8;i++){await touch('touchMove',g[1]+span*i/8);await W(30);tr.push((await box('#fkR'))[1])}await touch('touchEnd');await W(800);
let mono=1;for(let i=1;i<tr.length;i++)if(Math.abs(tr[i]-tr[i-1])>Math.max(70,span/3))mono=0;const s4=await box('#fkP'),c4=await box('#fkR');ok(w+' свайп: капсула едет без скачков и встаёт над шторкой',mono&&s4[1]-c4[3]>=8&&s4[1]-c4[3]<=20,tr+' → L'+await f.evaluate(()=>document.querySelector('#fk').dataset.l));
await f.locator('#fkR .tm').click();ok(w+' Фокус: пауза и Сброс',(await T('#fkRm'))==='Сброс');await f.locator('#fkR .tm').click();
// список программы прячет капсулу
await f.locator('.fkl[data-k=list]').click();await W(600);ok(w+' список программы: капсула скрыта',!/ on/.test(await cls('#fkR')));await f.locator('#fkS').click({position:{x:20,y:90}});await W(600);ok(w+' и вернулась',/ on/.test(await cls('#fkR')));
// конец отдыха
await f.evaluate(()=>{});for(let i=0;i<9&&sec(await T('#fkRt'))>16;i++)await f.locator('#fkRm').click();await W(800);
for(let i=0;i<20&&!/rfin/.test(await cls('#fkR'));i++){if(sec(await T('#fkRt'))<=8&&i<3){await S('fw')}await W(900)}
ok(w+' конец: зелёная, 0:00, следующий подсвечен',/rfin/.test(await cls('#fkR'))&&(await T('#fkRt'))==='0:00'&&/go/.test(await cls('#fk')));await W(350);await S('ffin');await W(2800);ok(w+' после отдыха капсула ушла',!/ on/.test(await cls('#fkR'))&&!/rest/.test(await cls('#fk')));
// обратно во время отдыха: последний подход → «Упражнение готово»
await f.locator('.fkg').first().click();await W(700);
await f.locator('.fkr0.cur .fkd').first().click();await W(700);await S('fd');const cd2=await box('#fkR'),sd=await box('#fkP');ok(w+' «Упражнение готово»: капсула над шторкой',sd[1]-cd2[3]>=8,cd2+' | '+sd);
await f.locator('#lMode button').first().click();await W(1000);const t5=await box('#rt');ok(w+' назад в таблицу: на месте, отсчёт идёт',Math.abs(t5[1]-c[1])<=1&&/run/.test(await cls('#rt')),t5+'');await S('t3');
for(let i=0;i<9&&sec(await T('#rVt'))>16;i++)await f.locator('#rM').click();for(let i=0;i<25&&!/rfin/.test(await cls('#rt'));i++)await W(700);ok(w+' таблица: конец и подсветка следующего',/rfin/.test(await cls('#rt'))&&await f.evaluate(()=>document.querySelectorAll('.lrow.rtnx').length)===1);await S('tfin');
await f.locator('#rP').click();ok(w+' +15 после конца: ещё 15 с',/run/.test(await cls('#rt'))&&sec(await T('#rVt'))<=15);
ok(w+' без сдвига вбок и ошибок JS',!errs.length&&await f.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),errs.join(' | '));await b.close()}
console.log(bad?'ИТОГ FAIL '+bad:'ИТОГ PASS');process.exit(bad?1:0)})()
