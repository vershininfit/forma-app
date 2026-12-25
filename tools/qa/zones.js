// Реальные зоны нажатия (с невидимым расширением), замер через elementFromPoint от центра кнопки.
// node zones.js state-base.json 390x844 [all] [метка]; без all выводит только кнопки, у которых видимый размер меньше 40 px: смотреть на «зона», не на «вид»
const {open,active}=require('./lib');const fs=require('fs');
const st=JSON.parse(fs.readFileSync(process.argv[2]||'state-base.json'));const vp=(process.argv[3]||'390x844').split('x').map(Number);const all=process.argv[4]==='all';
const M=(all)=>{const o=[];const E=[...document.querySelectorAll('button,[role=button],a,[data-a],label')];
 for(const e of E){const r=e.getBoundingClientRect();if(r.width<1||r.height<1||r.bottom<0||r.top>innerHeight)continue;const cx=r.left+r.width/2,cy=r.top+r.height/2;
 const own=(x,y)=>{const t=document.elementFromPoint(x,y);if(!t)return false;const b=t.closest('button,[role=button],a,[data-a],label');return b===e};
 if(!own(cx,cy))continue;let u=0,d=0,l=0,q=0;while(u<60&&own(cx,cy-u-1))u++;while(d<60&&own(cx,cy+d+1))d++;while(l<200&&own(cx-l-1,cy))l++;while(q<200&&own(cx+q+1,cy))q++;
 if(!all&&r.height>=40&&r.width>=40)continue;
 o.push(((e.innerText||e.getAttribute('aria-label')||'').trim().replace(/\s+/g,' ').slice(0,34)||'?')+' | '+e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+'.'+String(e.className.baseVal??e.className).slice(0,30)+' | da='+(e.dataset.a||'')+' | вид '+r.width.toFixed(0)+'x'+r.height.toFixed(0)+' y'+r.top.toFixed(0)+' | зона '+(l+q+1)+'x'+(u+d+1))}
 return o};
(async()=>{const {b,p,log}=await open({state:st,vp:{width:vp[0],height:vp[1]}});
const go=async(n,sub)=>{let f=await active(p);await f.locator(`button.tab[aria-label="${n}"]`).first().click();await p.waitForTimeout(1200);f=await active(p);if(sub){await f.getByText(sub,{exact:true}).locator('visible=true').first().click();await p.waitForTimeout(1200)}
 console.log('##',n,sub||'');(await f.evaluate(M,all)).forEach(x=>console.log('  ',x));await p.screenshot({path:`z-${n}-${sub||''}-${process.argv[5]||'a'}-${vp[0]}.png`})};
for(const [n,s] of [['Главная'],['Тренировки'],['Тренировки','Прогресс'],['Тренировки','Готовые'],['Тренировки','Библиотека'],['Питание'],['Питание','Моя норма'],['Питание','Рецепты']])await go(n,s).catch(e=>console.log(n,s,e.message.slice(0,200)));
console.log('LOG',log);await b.close()})();
