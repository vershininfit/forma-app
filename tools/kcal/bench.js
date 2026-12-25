// Модель из index.html против измеренных тренировок (непрямая калориметрия). Данные: bench.json (net — чистые ккал; веса, где их нет в статье, оценены).
const {FKCAL}=require('./sim.js');const B=require('./bench.json');
// имя класса → упражнение каталога, которое в него попадает
const {CAT}=require('./sim.js');const REP={};CAT.forEach(c=>{const k=FKCAL.cls(c);if(!REP[k]&&c.uni!==1&&c.fmt!=='time')REP[k]=c});
const exOf=id=>CAT.find(c=>c.id===id);
let e=[],by={};
B.forEach(b=>{const ex=[];b.sets.forEach(s=>{const full=Math.floor(s.n),part=s.n-full,mk=k=>s.t?{v:0,w:'',t:s.t,rest:s.rest,done:true}:{v:s.r*k,w:s.w,rest:s.rest,done:true};
  const c=s.t&&s.c==='core'?CAT.find(c=>/^Планка классическая/.test(c.n)):REP[s.c];const sets=Array.from({length:full},()=>mk(1));if(part>0)sets.push(mk(part));ex.push({id:c.id,mode:s.t?'time':'kg',eff:0,sets})});
 const r=FKCAL.session(ex,b.w,{exOf,sec:b.min*60,sex:b.sex,bf:b.bf,h:b.h,age:b.a}),d=r.kcal/b.net-1;e.push(d);(by[b.st]=by[b.st]||[]).push(Math.abs(d));
 console.log(b.name.padEnd(44),'измерено',String(Math.round(b.net)).padStart(4),' модель',String(r.kcal).padStart(4),(d>0?'+':'')+Math.round(d*100)+'%')});
const m=a=>a.reduce((x,y)=>x+y,0)/a.length;const bs=m(Object.values(by).map(m));
console.log('смещение '+Math.round(100*m(e))+'%, средняя ошибка '+Math.round(100*m(e.map(Math.abs)))+'%, по исследованиям '+Math.round(100*bs)+'%');
process.exit(Math.abs(m(e))<.06&&bs<.2?0:1);
