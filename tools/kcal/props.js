const {CAT,BY,FKCAL}=require('./sim.js');const assert=require('assert');
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;const pick=a=>a[Math.floor(rnd()*a.length)];
const exOf=id=>BY[id];const vis=CAT.filter(c=>!c.hid);
const typical={legs:[40,120],legm:[80,250],hip:[40,120],push:[20,100],pushbw:[0,0],pull:[20,90],pullbw:[0,0],trx:[0,0],ohp:[10,50],iso:[5,30],isobw:[0,0],calf:[20,100],core:[0,10],combo:[8,40],power:[0,24],carry:[16,40],cond:[0,0],mob:[0,0]};
function mkEx(c){const k=FKCAL.cls(c),[a,b]=typical[k],time=c.fmt==='time';const n=1+Math.floor(rnd()*4);
 return {id:c.id,mode:time?'time':'kg',eff:rnd()<.5?0:Math.ceil(rnd()*10),sets:Array.from({length:n},()=>({v:6+Math.floor(rnd()*15),w:b?Math.round(a+rnd()*(b-a)):'',t:20+Math.floor(rnd()*60),rest:30+Math.floor(rnd()*150),done:true}))}}
let worst=[],rates=[],fails=0,N=2000;
for(let i=0;i<N;i++){const sex=rnd()<.5?'f':'m',bw=Math.round(sex==='f'?45+rnd()*55:55+rnd()*75),ne=2+Math.floor(rnd()*9),list=Array.from({length:ne},()=>mkEx(pick(vis)));
 const r=FKCAL.session(list,bw,{exOf,sex}),r2=FKCAL.session(list,bw,{exOf,sex,sec:6*3600});
 const sets=list.reduce((s,x)=>s+x.sets.length,0),acct=list.reduce((s,x)=>s+x.sets.reduce((q,z)=>q+z.rest+(x.mode==='time'?z.t:z.v*3),0),0)+ne*45;
 const rate=r.kcal/(acct/60);rates.push(rate);
 try{assert(r2.kcal===r.kcal,'idle changes active');assert(r.kcal>0);assert(rate>0.8&&rate<16,'rate '+rate.toFixed(1));}
 catch(e){fails++;if(worst.length<6)worst.push(e.message+' | '+list.map(x=>BY[x.id].n+' '+x.sets.length+'×'+x.sets[0].v+' '+x.sets[0].w).join('; '))}}
rates.sort((a,b)=>a-b);const q=p=>rates[Math.floor(p*rates.length)].toFixed(1);
console.log('случайных тренировок',N,'нарушений',fails,'| ккал/мин учтённого времени: p5',q(.05),'p50',q(.5),'p95',q(.95),'max',rates[rates.length-1].toFixed(1));worst.forEach(w=>console.log('  ',w));
// монотонность
const sq=BY['63'];const one=(o)=>FKCAL.session([{id:'63',mode:'kg',eff:o.eff||0,sets:Array.from({length:o.n||3},()=>({v:o.v||10,w:o.w==null?60:o.w,rest:90,done:true}))}],o.bw||80,{exOf}).kcal;
assert(one({n:4})>one({n:3}));assert(one({w:100})>one({w:60}));assert(one({v:15})>one({v:10}));assert(one({bw:100})>one({bw:60}));assert(one({eff:9})>one({eff:3}));
console.log('монотонность: больше подходов/вес/повторы/масса/усилие → больше ккал ✓');
// мусорные данные
const junk=[{id:'63',mode:'kg',eff:'abc',sets:[{v:'x',w:'y',rest:-5,done:true},{v:99999,w:99999,rest:1e9,done:true},null,{done:true}]},{id:'нет',mode:'time',sets:[{t:1e9,done:true}]},null,{id:'71'}];
const j=FKCAL.session(junk,'??',{exOf,sec:-1});assert(Number.isFinite(j.kcal)&&j.kcal>=0&&j.kcal<3000,'junk '+j.kcal);
console.log('мусорные данные: конечное число',j.kcal,'✓');
assert(FKCAL.session([],80,{exOf}).kcal===0);assert(FKCAL.session(null,80,{}).kcal===0);console.log('пустая тренировка → 0 ✓');
