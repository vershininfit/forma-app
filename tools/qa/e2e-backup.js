/* Резервная копия: полный круг «сохранить файл → чистый телефон → восстановить» и сравнение всех разделов.
   Запуск из папки со статикой на :8765:  node tools/qa/e2e-backup.js */
const L=require('./lib.js'),fs=require('fs'),os=require('os'),path=require('path');
let bad=0;const ok=(c,t)=>{if(!c)bad++;console.log((c?'PASS ':'FAIL ')+t)};
const iso=n=>new Date(Date.now()-n*864e5).toISOString().slice(0,10);
const set=(w,v,done=true)=>({v,w,t:30,rest:90,done});
const ex=(id,n,sets,more={})=>({id,n,mode:'reps',sets,eff:4,my:'тяжеловато',pain:false,...more});
const sess=(d,k,t,more={})=>({d,k,wid:k,wn:'Низ '+k,pn:'Моя программа',t,sec:2700,kcal:310,pct:100,vol:2400,g:[],tn:'заметка к тренировке',ex:[ex(1,'Приседания',[set(60,8),set(65,6)],{pain:true,note:'колено'}),ex(2,'Тяга',[set(80,5)])],...more});
/* всё, что человек накопил */
const DATA={
 ob:1,
 profile:{name:'Анна Тестова',sex:'f',birth:'1990-05-04',h:168,w:64,bf:24,goal:'keep',lvl:2,where:'gym',created:iso(90),cau:['Колени'],cx:['knee'],cxs:{knee:2},hm:{t:iso(30),z:{knee:2}},preg:0,eq:['trx','db'],av:'',coach:{mode:'self',code:'',name:''}},
 hist:[sess(iso(40),'w1','10:00'),sess(iso(20),'w2','19:00'),sess(iso(3),'w1','08:00'),sess(iso(3),'w1','20:00',{cc:[{text:'комментарий тренера',t:1}]})],
 wt:[{d:iso(30),v:65.2},{d:iso(2),v:63.9}],
 meas:[{d:iso(30),waist:72,hip:98},{d:iso(2),waist:70,hip:97}],
 photos:[{d:iso(30),s:'data:image/jpeg;base64,/9j/AAAQ'},{d:iso(2),s:'data:image/jpeg;base64,/9j/BBBQ'}],
 progs:{programs:[{id:'p1',name:'Моя программа',open:true,workouts:[{id:'w1',name:'Низ',fav:true,ex:[{u:'u1',id:1,mode:'reps',sets:[set(60,8,false)]}]},{id:'w2',name:'Верх',ex:[]}]}]},
 plan:{prog:'p1',days:[0,2,4],time:'19:00',mins:45},
 set:{wRem:true,notif:[],snd:false,lcl:{loc1:{name:'Локальный клиент',updated:1,profile:{name:'Локальный клиент'},hist:[sess(iso(5),'c1','12:00')],wt:[{d:iso(5),v:70}]}},cxh:{loc1:[sess(iso(4),'c2','13:00')]},pz:[{a:iso(60),n:1}]},
 nutr:{nm:{k:1900,p:110,f:60,c:220},days:{[iso(1)]:[{n:'Творог',k:200,p:30,f:5,c:6}]}},
 xarch:[sess(iso(200),'old','10:00')],
 pend:[{k:'x',d:iso(1)}],
 demo:0,
};
const KEYS=Object.keys(DATA);
const seed=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>['forma.'+k,JSON.stringify(v)]));
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const J=v=>JSON.stringify(stable(v));
const readAll=p=>p.evaluate(keys=>Object.fromEntries(keys.map(k=>{const s=localStorage.getItem('forma.'+k);return [k,s==null?undefined:JSON.parse(s)]})),KEYS);
/* сравнение: всё из исходных данных должно быть на месте (приложение может дописывать своё) */
function lost(a,b,at=''){if(a===undefined)return [];if(a&&typeof a==='object'){if(!b||typeof b!=='object')return [at];if(Array.isArray(a)&&a.length!==b.length)return [at+' ('+b.length+' из '+a.length+')'];return Object.keys(a).flatMap(k=>lost(a[k],b[k],at+'.'+k))}return a===b?[]:[at]}
/* норма калорий nutr.nm пересчитывается из профиля при каждом открытии: это кэш, а не данные */
const noNm=v=>v&&v.nm?{...v,nm:undefined}:v;
const report=(label,src,got)=>{for(const k of KEYS){const l=lost(k==='nutr'?noNm(src[k]):src[k],got[k],k);ok(!l.length,label+': '+k+(l.length?' — потеряно: '+l.slice(0,4).join(', '):''))}};
const openData=async p=>{await p.evaluate(()=>window.postMessage({f:'forma',from:'home',t:'tab',to:'prof',sec:'data'},'*'));await p.waitForTimeout(1200);const f=await L.active(p);
 /* окно «Новая медаль» по засеянной истории закрывает кнопки: убираем его в проверке */
 for(const fr of p.frames())await fr.addStyleTag({content:'#mdOv{display:none!important}'}).catch(()=>{});return f};
const landing=async p=>{for(let i=0;i<30;i++){for(const f of p.frames()){const b=f.getByText('Войти в приложение').first();if(await b.isVisible().catch(()=>false)){await b.click();await p.waitForTimeout(700);return f}}await p.waitForTimeout(400)}throw new Error('нет кнопки «Войти в приложение»')};
(async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fbk-'));
 /* 1. сохранить файлом */
 let s=await L.open({state:seed(DATA),ctx:{acceptDownloads:true}});
 let f=await openData(s.p);const src=await readAll(s.p);
 /* путь iPhone: системное меню «Поделиться» с файлом */
 await f.evaluate(()=>{window.__sh=null;navigator.canShare=()=>true;navigator.share=async d=>{const x=d.files[0];window.__sh={n:x.name,ty:x.type,len:(await x.text()).length}}});
 await f.locator('#dSave').click();await s.p.waitForTimeout(900);const sh=await f.evaluate(()=>window.__sh);ok(sh&&/^forma-backup-.*\.json$/.test(sh.n)&&sh.len>1000,'меню «Поделиться» получает файл '+JSON.stringify(sh));
 /* без меню «Поделиться»: скачивание */
 await f.evaluate(()=>{navigator.canShare=undefined});
 const [dl]=await Promise.all([s.p.waitForEvent('download',{timeout:8000}),f.locator('#dSave').click()]);
 const file=path.join(tmp,dl.suggestedFilename());await dl.saveAs(file);
 const txt=fs.readFileSync(file,'utf8'),doc=JSON.parse(txt);
 console.log('файл:',dl.suggestedFilename(),Math.round(txt.length/1024*10)/10,'КБ; разделы:',Object.keys(doc).join(','));
 report('в файле',src,doc);
 ok(!/fnet|"tok"/.test(txt),'в файле нет токена сервера');
 ok(!s.log.filter(x=>x.k==='pageerror').length,'сохранение без ошибок '+JSON.stringify(s.log.slice(0,3)));await s.b.close();
 /* 2. чистый телефон → первый экран → «восстановить» */
 s=await L.open({});let lf=await landing(s.p);
 await lf.locator('[data-go="bk"]').first().click();await s.p.waitForTimeout(600);
 await lf.locator('#bkF').setInputFiles(file);await s.p.waitForTimeout(900);
 await lf.locator('[data-go="bkgo"]').click();await s.p.waitForTimeout(4000);
 report('чистый телефон',src,await readAll(s.p));
 /* после перезагрузки всё остаётся и видно в приложении */
 await s.p.reload();await s.p.waitForTimeout(3000);report('после перезапуска',src,await readAll(s.p));
 f=await openData(s.p);ok(/Анна/.test(await f.evaluate(()=>document.body.innerText)),'имя видно в Профиле');
 ok(!s.log.filter(x=>x.k==='pageerror').length,'восстановление без ошибок '+JSON.stringify(s.log.slice(0,3)));await s.b.close();
 /* 3. «Заменить» из Профиля поверх чужих данных */
 const OTHER={ob:1,profile:{name:'Пробный'},hist:[sess(iso(1),'zz','09:00')],wt:[{d:iso(1),v:90}],meas:[{d:iso(1),waist:90}]};
 s=await L.open({state:seed(OTHER)});f=await openData(s.p);await f.locator('#dImp').click();await s.p.waitForTimeout(600);
 await f.locator('#impF').setInputFiles(file);await s.p.waitForTimeout(900);await f.locator('#impRep').click();await s.p.waitForTimeout(3500);
 report('замена',src,await readAll(s.p));await s.b.close();
 /* 4. «Добавить к текущему»: ничего не пропадает ни с одной стороны */
 s=await L.open({state:seed(OTHER)});f=await openData(s.p);await f.locator('#dImp').click();await s.p.waitForTimeout(600);
 await f.locator('#impF').setInputFiles(file);await s.p.waitForTimeout(900);await f.locator('#impMerge').click();await s.p.waitForTimeout(3500);
 let got=await readAll(s.p);
 ok(got.hist.length===src.hist.length+1,'добавить: тренировки '+got.hist.length+' из '+(src.hist.length+1));
 ok((got.meas||[]).length===3,'добавить: замеры '+(got.meas||[]).length+' из 3');
 ok((got.photos||[]).length===2,'добавить: фото '+(got.photos||[]).length+' из 2');
 ok(!!(got.set&&got.set.lcl&&got.set.lcl.loc1&&got.set.cxh&&got.set.cxh.loc1),'добавить: клиенты и их тренировки');
 ok(!!(got.nutr&&got.nutr.days&&Object.keys(got.nutr.days).length),'добавить: питание');
 await s.b.close();
 /* 5. повреждённый и чужой файл не трогают данные */
 for(const [name,body] of [['обрезанный',txt.slice(0,txt.length/2)],['чужой','{"a":1}'],['битый раздел',JSON.stringify({...doc,hist:'x'})],['битая запись',JSON.stringify({...doc,hist:[null]})]]){
  const bf=path.join(tmp,'bad.json');fs.writeFileSync(bf,body);
  s=await L.open({state:seed(DATA)});f=await openData(s.p);const before=await readAll(s.p);await f.locator('#dImp').click();await s.p.waitForTimeout(600);
  await f.locator('#impF').setInputFiles(bf);await s.p.waitForTimeout(900);
  const offered=await f.evaluate(()=>document.querySelector('#impA2').style.display!=='none');
  ok(!offered&&J(before.hist)===J((await readAll(s.p)).hist),'файл «'+name+'» отклонён, данные целы');await s.b.close()}
 /* 6. на телефоне кончилось место: честная ошибка и прежние данные */
 s=await L.open({state:seed(OTHER)});f=await openData(s.p);await f.locator('#dImp').click();await s.p.waitForTimeout(600);
 await f.locator('#impF').setInputFiles(file);await s.p.waitForTimeout(900);
 for(const fr of s.p.frames())await fr.evaluate(()=>{const o=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='forma.progs'&&/Моя программа/.test(v))throw new DOMException('full','QuotaExceededError');return o.call(this,k,v)}}).catch(()=>{});
 await f.locator('#impRep').click();await s.p.waitForTimeout(2500);got=await readAll(s.p);
 ok(got.profile.name==='Пробный'&&got.hist.length===1,'нет места: прежние данные не перемешаны (имя '+got.profile.name+', тренировок '+got.hist.length+')');await s.b.close();
 /* 7. стирание удаляет всё личное */
 s=await L.open({state:seed(DATA)});f=await openData(s.p);await f.locator('#dWipe').click();await s.p.waitForTimeout(600);await f.locator('#wipeOk').click();await s.p.waitForTimeout(3500);
 const left=await s.p.evaluate(()=>['profile','hist','wt','meas','photos','nutr','xarch','set'].filter(k=>{const v=localStorage.getItem('forma.'+k);return v&&/Анна|data:image|waist|Творог|Локальный|Приседания/.test(v)}));
 ok(!left.length,'стереть всё: личных данных не осталось '+left.join(','));await s.b.close();
 /* 8. копия посреди тренировки: незавершённая тренировка переезжает вместе с подходами */
 const LIVE={pid:'p1',wid:'w1',wn:'Низ',pn:'Моя программа',t0:Date.now()-6e5,ex:[{u:'u1',id:1,mode:'reps',sets:[set(60,8,true),set(60,8,false)]}]};
 s=await L.open({state:{...seed(DATA),'forma.live':JSON.stringify(LIVE)},ctx:{acceptDownloads:true}});f=await openData(s.p);await f.evaluate(()=>{navigator.canShare=undefined});
 const [d2]=await Promise.all([s.p.waitForEvent('download'),f.locator('#dSave').click()]);const f2=path.join(tmp,'live.json');await d2.saveAs(f2);
 const lv=JSON.parse(fs.readFileSync(f2)).live;ok(lv&&lv.ex&&lv.ex[0].sets[0].done===true,'идущая тренировка есть в файле');await s.b.close();
 s=await L.open({});lf=await landing(s.p);await lf.locator('[data-go="bk"]').click();await s.p.waitForTimeout(600);await lf.locator('#bkF').setInputFiles(f2);await s.p.waitForTimeout(900);await lf.locator('[data-go="bkgo"]').click();await s.p.waitForTimeout(4000);
 const lg=await s.p.evaluate(()=>JSON.parse(localStorage.getItem('forma.live')||'null'));ok(lg&&lg.ex&&lg.ex[0].sets[0].done===true,'идущая тренировка восстановлена с отмеченным подходом');await s.b.close();
 /* 9. старый файл копии (без замеров и фото) читается и не стирает то, что уже есть */
 const old={...doc,v:2};delete old.meas;delete old.photos;delete old.live;delete old.demo;const of=path.join(tmp,'old.json');fs.writeFileSync(of,JSON.stringify(old));
 s=await L.open({state:seed(OTHER)});f=await openData(s.p);await f.locator('#dImp').click();await s.p.waitForTimeout(600);await f.locator('#impF').setInputFiles(of);await s.p.waitForTimeout(900);await f.locator('#impRep').click();await s.p.waitForTimeout(3500);
 got=await readAll(s.p);ok(got.profile.name==='Анна Тестова'&&got.hist.length===src.hist.length&&got.meas.length===1,'старая копия v2: восстановлена, имеющиеся замеры не стёрты');await s.b.close();
 console.log(bad?'ИТОГ: FAIL '+bad:'ИТОГ: PASS');process.exit(bad?1:0)})().catch(e=>{console.error(e);process.exit(1)});
