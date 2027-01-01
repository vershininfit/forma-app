// Сквозная проверка связи тренер ↔ клиент: всё, что сделано на тренировке, доходит до открытой карточки без перезагрузки.
// Запуск: (cd server && PORT=8787 node src/dev.js) & python3 -m http.server 8765 & NODE_PATH=$(npm root -g) node tools/qa/e2e-sync.js [папка для снимков]
const {open}=require('./lib.js');
const OUT=process.argv[2]||'/tmp/qa/sync';require('fs').mkdirSync(OUT,{recursive:true});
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
  await tap(tp,'#shX',800);
  const C=await open({state:API,wait:500});const cp=C.p;logs.push(['клиент',C.log]);
  await cp.goto(url);await wait(3000);await tap(cp,'#shGo',5000);
  await goClients();await tap(tp,'text=Анна',2500);   // дальше тренер не трогает телефон: карточка открыта
  const card=async()=>await (await (await tp.$('iframe.on')).contentFrame()).evaluate(()=>document.querySelector('#scCl').innerText);
  const hist=()=>tp.evaluate(()=>{const c=Object.values((FS.get('sync')||{}).clients||{})[0];return (c&&c.hist)||[]});
  const until=async(fn,ms=15000)=>{const t=Date.now();while(Date.now()-t<ms){if(await fn())return ((Date.now()-t)/1000).toFixed(1);await wait(500)}return null};
  const cf=async()=>await (await cp.$('iframe.on')).contentFrame();
  await (await cf()).getByText('Начать',{exact:true}).first().click();await wait(3000);
  const f=await cf(),q=s=>f.locator(s).first();
  const put=async(k,n,v)=>{await q('input[data-k="'+k+'"][data-s="'+n+'"]').fill(v);await q('input[data-k="'+k+'"][data-s="'+n+'"]').blur();await wait(200)};
  await put('w',0,'12.5');await put('v',1,'10');await put('w',1,'15');
  await q('[data-l="done"][data-s="0"]').click();await wait(900);await q('[data-l="done"][data-s="1"]').click();await wait(900);
  await q('textarea[data-l="my"]').fill('Левое колено тянуло на третьем');await q('textarea[data-l="my"]').blur();await q('[data-l="pain"]').click();await wait(1200);
  await q('#fDone').click();await wait(2000);
  await (await cf()).locator('button:visible',{hasText:/^Готово$/}).last().click();
  let sec=await until(async()=>(await hist()).length===1);ok(sec!==null,'тренировка дошла до тренера, секунд: '+sec);
  const h=(await hist())[0]||{ex:[{sets:[]}]},x=h.ex[0];
  ok(h.wn==='День 1 · Ноги'&&h.pn==='Ноги и спина'&&!!h.d&&!!h.t,'название, программа, дата и время');
  ok(x.sets.filter(s=>s.done).length===2&&x.sets.length===3&&+x.sets[0].w===12.5&&+x.sets[1].v===10&&+x.sets[1].w===15,'подходы: сколько сделано, повторы и вес');
  ok(x.my==='Левое колено тянуло на третьем'&&x.pain===1,'заметка клиентки и дискомфорт');
  await wait(2500);await shot(tp,'s1-live');let t=await card();
  ok(/Последняя тренировка/.test(t)&&!/Тренировок ещё не было/.test(t),'шапка открытой карточки обновилась сама');
  ok(/Дискомфорт: /.test(t),'сигнал о дискомфорте появился сам');
  ok(/Программы/.test(t)&&/Ноги и спина/.test(t)&&!/undefined/.test(t),'вкладки и программа клиента на месте');
  await tap(tp,'text=Недавние тренировки',1200);await tap(tp,'#rcSh .rcb',1800);await shot(tp,'s2-detail');
  const d=(await allText(tp)).replace(/\s+/g,' ');
  ok(/2 из 3 подх\./.test(d)&&/8×12,5, 10×15/.test(d)&&!/10×15, 8(?!×)/.test(d),'в подробностях только выполненные подходы: 2 из 3');
  ok(/не выполнено, по плану/.test(d),'пропущенные упражнения помечены');

  // ----- без интернета -----
  await tp.reload();await wait(3500);await goClients();await tap(tp,'text=Анна',2500);
  await C.ctx.setOffline(true);
  await cp.evaluate(()=>{const h=FS.get('hist'),a=Object.assign({},h[0],{t:'18:00',sec:1800,wn:'День 2 · Спина',pct:100});FS.set('hist',h.concat([a]));NET.onStore('hist')});
  await wait(6000);ok((await hist()).length===1,'без интернета до тренера не доходит (и не теряется)');
  await C.ctx.setOffline(false);
  sec=await until(async()=>(await hist()).length===2,30000);ok(sec!==null,'после появления интернета дошло само, секунд: '+sec);

  // ----- вес и данные о себе -----
  await cp.evaluate(()=>{const d=new Date(),iso=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);
    FS.set('wt',[{d:iso,v:63.5}]);NET.onStore('wt');const p=FS.get('profile');p.goal='force';p.h=168;FS.set('profile',p);NET.onStore('profile')});
  sec=await until(async()=>/Сила и выносливость/.test(await card()));ok(sec!==null,'цель появилась в открытой карточке, секунд: '+sec);
  ok(await tp.evaluate(()=>{const c=Object.values(FS.get('sync').clients)[0];return c.wt.length===1&&c.wt[0].v===63.5&&c.profile.h===168}),'вес и рост у тренера');

  // ----- клиентка убирает приложение и тренер открывает своё заново -----
  await cp.close();await tp.reload();await wait(4000);ok((await hist()).length===2,'история у тренера хранится и после перезапуска');
  for(const [n,l] of logs){const e=l.filter(x=>x.k==='pageerror');ok(!e.length,'нет ошибок в коде: '+n+(e.length?' '+JSON.stringify(e.slice(0,3)):''))}
  await T.b.close();await C.b.close();
  console.log(bad?'ИТОГ: FAIL '+bad:'ИТОГ: PASS');process.exit(bad?1:0);
})().catch(e=>{console.log('СБОЙ',e.stack.slice(0,900));process.exit(2)});
