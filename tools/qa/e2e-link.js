// Сквозная проверка ссылки клиенту: телефон тренера и телефоны клиента на тестовом сервере.
// Запуск: (cd server && PORT=8787 node src/dev.js) & python3 -m http.server 8765 & NODE_PATH=$(npm root -g) node tools/qa/e2e-link.js [папка для снимков]
const {open}=require('./lib.js');
const OUT=process.argv[2]||'/tmp/qa/link';require('fs').mkdirSync(OUT,{recursive:true});
const API={'fnet.api':'http://127.0.0.1:8787'};
let bad=0;const ok=(c,t)=>{console.log((c?'PASS ':'FAIL ')+t);if(!c)bad++};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const frames=p=>p.frames();
async function find(p,sel){for(const f of frames(p)){const l=f.locator(sel).first();if(await l.isVisible().catch(()=>false))return l}return null}
async function tap(p,sel,ms=900){const l=await find(p,sel);if(!l){console.log('  нет на экране: '+sel);return false}await l.click();await wait(ms);return true}
async function allText(p){let t='';for(const f of frames(p)){t+=await f.evaluate(()=>{const on=f=>document.body?document.body.innerText:'';return on()}).catch(()=>'')+'\n'}return t}
const shellText=p=>p.evaluate(()=>{const e=document.getElementById('shx');return e?e.innerText:''});
const F=(p,k)=>p.evaluate(k=>FS.get(k),k);
const shot=(p,n)=>p.screenshot({path:OUT+'/'+n+'.png'});

(async()=>{
  const logs=[];
  // ----- тренер -----
  const T=await open({state:API,wait:3000});const tp=T.p;logs.push(['тренер',T.log]);
  const claim=await tp.evaluate(()=>NET.claim('Dev-Coach-Code-1'));ok(claim.ok,'тренер вошёл по коду');
  await tp.evaluate(()=>{
    const set=FS.get('set')||{wRem:true,notif:[]};set.lcl={lcAnna1:{name:'Анна',local:1,created:Date.now(),zones:[],note:'после перерыва',profile:{},hist:[],wt:[]}};FS.set('set',set);
    const ex=(id,u)=>({id,u,mode:'reps',sets:[{v:12,w:'',t:'',rest:60},{v:12,w:'',t:'',rest:60}],note:'',link:false});
    const src=(window.FORMA_START||[]).map(t=>t.workouts[0]);
    const pg=FS.get('progs')||{programs:[]};pg.programs=(pg.programs||[]).concat([{id:'pAnna',name:'Ноги и спина',desc:'',forClient:'lcAnna1',workouts:[{id:'w1',name:'День 1 · Ноги',desc:'',ex:src[0].ex},{id:'w2',name:'День 2 · Спина',desc:'',ex:src[1].ex}]}]);FS.set('progs',pg);
    FS.set('ob',1);FS.set('profile',Object.assign({name:'Валерий',created:'2026-01-01'},FS.get('profile')||{},{coach:{mode:'coach',code:'',name:''}}));
  });
  await tp.reload();await wait(3500);
  const goClients=async()=>{await tp.evaluate(()=>{window.postMessage({f:'forma',from:'home',t:'tab',to:'clients'},'*')});await wait(1800)};
  await goClients();await shot(tp,'t1-clients');
  ok(await tap(tp,'text=Анна',1500),'карточка клиента открылась');await shot(tp,'t2-card');
  ok(await tap(tp,'#clSend',2000),'нажат самолётик');await shot(tp,'t3-link');
  const sheet=await shellText(tp);const url=(sheet.match(/http\S+\?k=[A-Z0-9]{10}/)||[])[0];
  ok(!!url,'ссылка создана: '+url);ok(/Ссылка готова/.test(sheet)&&/Ноги и спина/.test(sheet),'в окне названа программа клиента');
  await tap(tp,'#shQr',1800);await shot(tp,'t4-qr');ok(await tp.evaluate(()=>!!document.querySelector('#shx .qr svg path')),'QR нарисован');
  if(process.env.QR_OUT){const el=await tp.$('#shx .qr svg');await el.screenshot({path:process.env.QR_OUT})}
  await tap(tp,'#shX');await wait(800);await shot(tp,'t5-card-sent');
  ok(/ещё не открыта/.test(await allText(tp)),'у тренера: отправлено, ещё не открыто');

  // ----- клиент: новый телефон -----
  const C=await open({state:API,wait:500});const cp=C.p;logs.push(['клиент',C.log]);
  await cp.goto(url);await wait(3000);await shot(cp,'c1-open');
  let s=await shellText(cp);ok(/Анна, ваша программа готова/.test(s)&&/День 1 · Ноги/.test(s)&&/День 2 · Спина/.test(s),'клиент видит свою программу сразу, без анкеты');
  await tap(cp,'#shP [data-p="Колени"]',300);
  await tap(cp,'#shGo',5000);await shot(cp,'c2-home');
  ok((await shellText(cp))==='','окно закрылось, открыта Главная');
  const hf=async()=>{const f=await (await cp.$('iframe.on')).contentFrame();return f.evaluate(()=>document.body.innerText)};let home=await hf();ok(/День 1/.test(home)&&/Начать/.test(home),'в «Сегодня» первая тренировка и кнопка «Начать»');ok(!/Тренер · тренер/.test(home),'нет «Тренер · тренер»');
  {const f=await (await cp.$('iframe.on')).contentFrame();await f.getByText('Начать',{exact:true}).first().click();await wait(2500);await shot(cp,'c2b-start');
   ok(/Присед|Подход|подход|упражнен/i.test(await allText(cp))&&!/Нет тренировки/.test(await cp.evaluate(()=>{const i=document.querySelector('iframe.on');return i.contentDocument.body.innerText})),'«Начать» открывает тренировку');
   await cp.evaluate(()=>{FS.set('live',null);__forma.sh.bcast('live')});await wait(500);await cp.reload();await wait(3500)}
  const prof=await F(cp,'profile');ok(prof.name==='Анна'&&prof.coach.mode==='has'&&(prof.cau||[]).includes('Колени'),'профиль: имя, тренер, колени');
  ok(!(await F(cp,'wt')||[]).length,'вес не записан сам собой');
  const pg=await F(cp,'progs');ok(pg.programs.filter(p=>p.name==='Ноги и спина').length===1,'программа одна, без повторов');
  ok(await cp.evaluate(()=>!location.search),'код из адреса убран');
  await cp.reload();await wait(3500);ok(/День 1/.test(await allText(cp))&&!(await find(cp,'text=Войти в приложение')),'после перезагрузки всё на месте');

  // ----- тренер видит «открыл» -----
  await wait(1500);await goClients();await tap(tp,'text=Анна',1500);await shot(tp,'t6-card-opened');
  let tt=await allText(tp);ok(/открыл\(а\) сегодня|Ссылка открыта сегодня/.test(tt),'у тренера: открыл(а) сегодня');
  ok(await tp.evaluate(()=>{const s=FS.get('set');return !s.lcl.lcAnna1&&Object.keys(s.lclx||{}).length===1}),'карточка переехала на аккаунт клиента без задвоения');
  ok(await tp.evaluate(()=>{const id=Object.keys(FS.get('set').lclx)[0];return FS.get('progs').programs.some(p=>p.forClient===id)}),'программа клиента осталась в его карточке');

  // ----- тренер присылает новую программу -----
  await tp.evaluate(()=>{const id=Object.keys(FS.get('set').lclx)[0];const src=window.FORMA_START.map(t=>t.workouts[0]);
    window.postMessage({f:'forma',from:'work',t:'coach-prog',uid:id,kind:'prog',name:'Верх тела',data:{name:'Верх тела',desc:'',workouts:[{name:'Грудь и руки',ex:src[2].ex}]},key:'prog:p2'},'*')});
  await wait(4000);await shot(cp,'c3-new');
  ok(/Грудь и руки/.test(await hf()),'новая программа появилась у клиента и стоит в «Сегодня»');

  // ----- первая тренировка и анкета -----
  await cp.evaluate(()=>{const d=new Date(),iso=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);
    const h=[{d:iso,k:'w',wn:'Грудь и руки',pn:'Верх тела',t:'10:30',sec:1500,kcal:180,pct:100,vol:900,ex:[{id:1,n:'Присед',mode:'reps',sets:[{v:12,w:20,done:true}]}]}];FS.set('hist',h);__forma.sh.bcast('hist');NET.onStore('hist');__forma.sh.show('home')});
  await wait(5000);ok((await shellText(cp))==='','анкета не лезет поверх экрана медали');await cp.evaluate(()=>{const m=document.getElementById('mdOv');if(m)m.remove()});await wait(3500);s=await shellText(cp);ok(/Заполните данные о себе/.test(s),'после первой тренировки мягко предложено заполнить данные');await shot(cp,'c4-ask');
  await tap(cp,'#shY',600);await tap(cp,'#fSex [data-v="f"]',100);await cp.fill('#fB','1990-05-14');await cp.fill('#fH','168');await cp.fill('#fW','63,5');await tap(cp,'#fG [data-v="force"]',100);await tap(cp,'#fL [data-v="2"]',100);await shot(cp,'c5-form');
  await tap(cp,'#fOk',1500);await shot(cp,'c6-saved');
  const p2=await F(cp,'profile');ok(p2.h===168&&p2.w===63.5&&p2.goal==='force'&&p2.birth==='1990-05-14','анкета записана');
  await tap(cp,'#shX',600);await wait(6000);
  await tp.reload();await wait(3500);await goClients();await tap(tp,'text=Анна',1500);await shot(tp,'t7-card-trained');
  tt=await allText(tp);ok(/тренировка сегодня/.test(tt),'у тренера: тренировка сегодня');

  // ----- тот же клиент, второй телефон (или значок на экране «Домой») -----
  const C2=await open({state:API,wait:2500});const cp2=C2.p;logs.push(['клиент-2',C2.log]);
  await tap(cp2,'text=Войти в приложение',1500);await shot(cp2,'d1-login');
  await tap(cp2,'[data-go="code"]',800);const ta=await find(cp2,'#lcIn');await ta.fill(url);await tap(cp2,'[data-go="lcgo"]',3000);await shot(cp2,'d2-paste');
  ok(/ваша программа готова/.test(await shellText(cp2)),'вставленная ссылка открывает программу');
  await tap(cp2,'#shGo',5000);await shot(cp2,'d3-home');
  const h2=await F(cp2,'hist')||[];ok(h2.length===1&&h2[0].wn==='Грудь и руки','история тренировок вернулась на второй телефон');
  ok((await F(cp2,'profile')).h===168,'данные о себе вернулись');
  await wait(3500);ok(!/Заполните данные о себе/.test(await shellText(cp2)),'на втором телефоне анкету повторно не просят');
  await wait(1000);ok(await tp.evaluate(()=>Object.keys((FS.get('sync')||{}).clients||{}).length===1),'у тренера по-прежнему один клиент');

  // ----- телефон тренера не должен превращаться в клиентский -----
  await tp.goto(url);await wait(3000);await tap(tp,'#shGo',2500);await shot(tp,'t8-own-link');
  ok(/телефон тренера/.test(await shellText(tp)),'тренеру по своей ссылке: отказ, данные целы');
  await tap(tp,'#shX,text=Перейти в приложение',800);

  for(const [n,l] of logs){const e=l.filter(x=>x.k==='pageerror'||x.k==='console'&&!/Failed to load resource/.test(x.t));ok(!e.length,'нет ошибок в коде: '+n+(e.length?' '+JSON.stringify(e.slice(0,4)):''))}
  await T.b.close();await C.b.close();await C2.b.close();
  console.log(bad?'ИТОГ: FAIL '+bad:'ИТОГ: PASS');process.exit(bad?1:0);
})().catch(e=>{console.log('СБОЙ',e.stack);process.exit(2)});
