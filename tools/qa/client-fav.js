// избранное в карточке клиента внизу над «Недавними» и в «Мои». node tools/qa/client-fav.js (рядом нужен state-tr.json из mkstates)
const {open,active}=require('./lib');
const st=JSON.parse(require('fs').readFileSync('state-tr.json'));
const S=JSON.parse(st['forma.set']);
const cid=Object.keys(S.lcl)[0];
S.lcl[cid].hist=[{d:'2026-12-22',wn:'Низ и кор',sec:1800,done:9,total:9,ex:[]}];st['forma.set']=JSON.stringify(S);const D=JSON.parse(st['forma.progs']);const ex=D.programs[0].workouts[0].ex;
const W1=(id,n)=>({id,name:n,ex,done:false,fav:true});
D.programs.push({id:'cp1',name:'Программа Анны',forClient:cid,workouts:[W1('cw1','Низ и кор'),W1('cw2','Верх')]},
 {id:'cbox',name:'Отдельные',box:true,forClient:cid,workouts:[{id:'cw3',name:'Отдельная',ex,done:false}]},
 {id:'mybox',name:'Отдельные',box:true,workouts:[W1('mw1','Моя отдельная')]});
st['forma.progs']=JSON.stringify(D);
(async()=>{let bad=0;const ok=(n,c,x='')=>{if(!c)bad++;console.log((c?'PASS ':'FAIL ')+n+' '+x)};
for(const [w,h] of [[390,844],[360,640],[320,568]]){const {b,p,log}=await open({state:st});await p.setViewportSize({width:w,height:h});const M=ms=>p.waitForTimeout(ms);let f=await active(p);
const order=(sel)=>f.evaluate(s=>{const g=q=>{const e=document.querySelector(s+' '+q);if(!e)return null;const r=e.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)]};return {prog:g('.prog'),fav:g('.fvn'),rec:g('[data-rcn],[data-rcl]')}},sel);
await f.locator('button.tab[aria-label="Клиенты"]').click();await M(1200);f=await active(p);await f.getByText('Анна QA').locator('visible=true').first().click();await M(1800);
let o=await order('#clRest');await p.screenshot({path:`fav-c-${w}.png`});
ok(w+' клиент: избранное после программ, над «Недавними»',o.fav&&o.prog&&o.fav[0]>o.prog[0]&&(!o.rec||o.fav[1]<=o.rec[0]+2),JSON.stringify(o));
await f.locator('[data-cfvn]').click();await M(700);o=await order('#clRest');await p.screenshot({path:`fav-co-${w}.png`});
const rows=await f.locator('#clRest .fvr').count();const vis=await f.locator('#clRest .fvr').first().isVisible();ok(w+' клиент: раскрывается, тренировки видны',rows===2&&vis&&o.fav[0]>=0,rows+' '+JSON.stringify(o));
await f.locator('[data-cfvn]').click();await M(500);
 await f.locator('#clRest [data-rcl]').click();await M(900);const sheet=await f.locator('#rcSh .rcr').count();ok(w+' «Недавние» открываются, избранное в лист не попало',sheet===1,sheet+'');
await p.reload();await M(2500);f=await active(p);await f.locator('button.tab[aria-label="Тренировки"]').first().click();await M(1300);f=await active(p);
o=await order('#sW, body');await p.screenshot({path:`fav-m-${w}.png`});
const t=await f.locator('[data-fvn]').locator('visible=true').first().textContent().catch(()=>'');ok(w+' «Мои»: избранное из «Отдельных» считается',/· 1/.test(t),t);
ok(w+' ошибок JS нет',!log.filter(l=>l.k==='pageerror').length,JSON.stringify(log.slice(0,2)));await b.close()}
console.log(bad?'ИТОГ FAIL '+bad:'ИТОГ PASS')})()
