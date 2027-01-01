/* Forma: личный кабинет. Полная копия данных человека на сервере и сведение нескольких телефонов.
   Каждая запись (тренировка, программа, замер, день питания, настройка) живёт отдельно: два телефона не затирают друг друга, удалённое удаляется везде.
   Порядок всегда такой: сначала забрать чужие изменения, свести, потом отправить свои. Ничего не стирается, если память телефона пропала: данные возвращаются с сервера.
   Фото тела сюда не входят. Вызывает NET (index.html). Серверная часть: server/src/cabinet.js */
var CAB=(function(){
 var KEY="fnet.cab",busy=null,again=false,LIM=380*1024;
 /* какие виды записей лежат в каждом разделе хранилища */
 var SK={hist:["hist"],xarch:["xa"],wt:["wt"],meas:["meas"],progs:["prog","px"],nutr:["nd","nx"],set:["set","lcl","ch"],profile:["doc"],plan:["doc"],cur:["doc"]},OF={hist:"hist",xa:"xarch",wt:"wt",meas:"meas",prog:"progs",px:"progs",nd:"nutr",nx:"nutr",set:"set",lcl:"set",ch:"set"};
 var SKIP={bk:1,notif:1,cnorm:1,inbox:1};   /* относится к самому телефону или приходит своим путём */
 var ISO=/^\d{4}-\d{2}-\d{2}$/;
 function obj(x){return x&&typeof x==="object"&&!Array.isArray(x)?x:{}}
 function arr(x){return Array.isArray(x)?x:[]}
 function isO(x){return !!x&&typeof x==="object"&&!Array.isArray(x)}
 function cl(x){return JSON.parse(JSON.stringify(x))}
 function own(o,k){return Object.prototype.hasOwnProperty.call(o,k)}
 /* отпечаток: не зависит от порядка полей */
 function st(v){if(v===null||typeof v!=="object")return JSON.stringify(v===undefined?null:v);if(Array.isArray(v))return "["+v.map(st).join(",")+"]";return "{"+Object.keys(v).sort().filter(function(k){return v[k]!==undefined}).map(function(k){return JSON.stringify(k)+":"+st(v[k])}).join(",")+"}"}
 function h53(s){var a=0xdeadbeef,b=0x41c6ce57;for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);a=Math.imul(a^c,2654435761);b=Math.imul(b^c,1597334677)}a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);return (4294967296*(2097151&b)+(a>>>0)).toString(36)}
 function fp(v){return h53(st(v))}
 function bytes(s){try{return new TextEncoder().encode(s).length}catch(e){return s.length*2}}
 function hid(h){return String(h.d)+"|"+(h.k||"")+"|"+(h.t||"")+"|"+(+h.sec||0)}   /* тот же номер, что у тренировки в /v1/sync */
 function sid(s){s=String(s).replace(/\u0000/g,"");return s.length>240?s.slice(0,220)+"~"+h53(s):s}
 function numbered(list,idf){var n={};return list.map(function(x){var i=sid(idf(x));n[i]=(n[i]||0)+1;return [n[i]>1?i+"#"+n[i]:i,x]})}
 function good(list){return arr(list).filter(function(x){return isO(x)&&!x.demo})}

 /* раздел хранилища -> записи [вид, номер, значение] */
 function split(sk,v){var out=[];
  function add(k,i,x){if(x!==undefined&&x!==null)out.push([k,i,x])}
  if(sk==="hist"||sk==="xarch")numbered(good(v),hid).forEach(function(q){add(sk==="hist"?"hist":"xa",q[0],q[1])});
  else if(sk==="wt"||sk==="meas")numbered(good(v).filter(function(x){return ISO.test(x.d)}),function(x){return x.d}).forEach(function(q){add(sk,q[0],q[1])});
  else if(sk==="progs"){if(!isO(v))return out;var o=[],x={};
   numbered(good(v.programs),function(p){return p.id==null?"?":p.id}).forEach(function(q){var p=cl(q[1]);delete p.open;arr(p.workouts).forEach(function(w){if(w)delete w.done});o.push(q[0]);add("prog",q[0],p)});
   for(var k in v)if(k!=="programs")x[k]=v[k];add("px","x",{o:o,x:x})}
  else if(sk==="nutr"){if(!isO(v))return out;var d=obj(v.days);Object.keys(d).forEach(function(k){if(ISO.test(k)&&Array.isArray(d[k])&&d[k].length)add("nd",k,d[k])});Object.keys(v).forEach(function(k){if(k!=="days")add("nx",sid(k),v[k])})}
  else if(sk==="set"){if(!isO(v))return out;Object.keys(v).forEach(function(k){if(SKIP[k])return;
    if(k==="lcl"&&isO(v.lcl)){Object.keys(v.lcl).forEach(function(c){add("lcl",sid(c),v.lcl[c])});return}
    if(k==="cxh"&&isO(v.cxh)){Object.keys(v.cxh).forEach(function(c){numbered(good(v.cxh[c]),hid).forEach(function(q){add("ch",sid(c+"~"+q[0]),{c:c,h:q[1]})})});return}
    add("set",sid(k),v[k])})}
  else if(v!==null&&v!==undefined&&(sk!=="profile"||Object.keys(obj(v)).length))add("doc",sk,v);
  return out}
 function byD(a){return a.map(function(x,i){return [x,i]}).sort(function(p,q){var x=p[0],y=q[0];return x.d<y.d?-1:x.d>y.d?1:(x.t||"")<(y.t||"")?-1:(x.t||"")>(y.t||"")?1:p[1]-q[1]}).map(function(q){return q[0]})}
 /* записи -> раздел хранилища; cur: что сейчас на телефоне (примеры и раскрытые карточки остаются) */
 function join(sk,it,cur){
  if(sk==="hist"||sk==="xarch"||sk==="wt"||sk==="meas")return byD(arr(cur).filter(function(x){return isO(x)&&x.demo}).concat(it.map(function(q){return q[2]})));
  if(sk==="progs"){var px=null,P={},ids=[],was={};arr(obj(cur).programs).forEach(function(p){if(p)was[p.id]=p});
   it.forEach(function(q){if(q[0]==="px")px=q[2];else{P[q[1]]=cl(q[2]);ids.push(q[1])}});
   var o=arr(px&&px.o).filter(function(i){return own(P,i)});ids.forEach(function(i){if(o.indexOf(i)<0)o.push(i)});
   var r={},x=obj(px&&px.x),k;for(k in x)r[k]=x[k];
   r.programs=o.map(function(i){var p=P[i],w=was[p.id];p.open=!!(w&&w.open);var dn={};arr(w&&w.workouts).forEach(function(z){if(z)dn[z.id]=z.done});arr(p.workouts).forEach(function(z){if(z)z.done=!!dn[z.id]});return p});return r}
  if(sk==="nutr"){var n={};it.forEach(function(q){if(q[0]==="nx")n[q[1]]=q[2]});n.days={};it.forEach(function(q){if(q[0]==="nd")n.days[q[1]]=q[2]});return n}
  if(sk==="set"){var s={},c=obj(cur);for(var z in SKIP)if(c[z]!==undefined)s[z]=c[z];if(!s.notif)s.notif=[];
   it.forEach(function(q){if(q[0]==="set")s[q[1]]=q[2];else if(q[0]==="lcl")(s.lcl=isO(s.lcl)?s.lcl:{})[q[1]]=q[2];else if(q[0]==="ch"&&q[2]&&q[2].h){s.cxh=isO(s.cxh)?s.cxh:{};(s.cxh[q[2].c]=arr(s.cxh[q[2].c])).push(q[2].h)}});
   if(isO(s.cxh))for(var i in s.cxh)s.cxh[i]=byD(s.cxh[i]);return s}
  return it.length?it[0][2]:null}

 /* одну запись изменили и здесь, и на другом телефоне. a: здесь, b: в кабинете; first: этот телефон входит в кабинет впервые */
 function empty(v){return v===undefined||v===null||v===""||(Array.isArray(v)&&!v.length)}
 function fill(a,b){var r={},k;for(k in b)r[k]=b[k];for(k in a)if(!empty(a[k])||!own(r,k))r[k]=a[k];return r}
 function uni(a,b,f){var r=arr(a).slice(),s={};r.forEach(function(x){s[f(x)]=1});arr(b).forEach(function(x){var q=f(x);if(!s[q]){s[q]=1;r.push(x)}});return r}
 function merge(k,i,a,b,first){
  if(k==="nd")return uni(a,b,function(e){return e&&e.id||st(e)});
  if(k==="meas"||k==="nx"&&isO(a)&&isO(b))return fill(a,b);
  if(k==="px"){return {o:uni(a.o,b.o,String),x:fill(obj(a.x),obj(b.x))}}
  if(k==="lcl"){var r=fill(obj(a),obj(b));["hist","wt","meas"].forEach(function(f){if(obj(a)[f]&&obj(b)[f])r[f]=byD(uni(a[f],b[f],f==="hist"?hid:function(x){return x&&x.d}))});return r}
  if(k==="doc"){if(i==="cur")return {v:Math.max(+a.v||0,+b.v||0)};if(i==="profile")return fill(obj(a),obj(b));return first&&!(a&&a.prog!=null)?b:a}
  if(k==="set"){if(isO(a)&&isO(b))return fill(a,b);if(Array.isArray(a)&&Array.isArray(b))return uni(a,b,st);return first?b:a}
  if(k==="hist"||k==="xa"||k==="ch")return st(b).length>st(a).length?b:a;   /* подробная запись важнее урезанной */
  return first?b:a}

 function load(uid){var s=null;try{s=JSON.parse(localStorage.getItem(KEY)||"null")}catch(e){}
  return isO(s)&&s.u===uid&&isO(s.m)?s:{u:uid,c:0,m:{},f:1,t:0}}
 function save(s){try{localStorage.setItem(KEY,JSON.stringify(s));return true}catch(e){return false}}
 function raw(k){try{return localStorage.getItem("forma."+k)}catch(e){return null}}
 function epoch(){return raw("rst")}
 function skOf(key){var k=key.slice(0,key.indexOf("\n"));return k==="doc"?key.slice(4):OF[k]}

 function apply(s,list,o){var g={},ch=[];
  list.forEach(function(q){var sk=q[0]==="doc"?q[1]:OF[q[0]];if(sk&&own(SK,sk))(g[sk]=g[sk]||[]).push(q)});
  Object.keys(g).forEach(function(sk){var cur=o.get(sk),M={},ord=[],diff=false;
   split(sk,cur).forEach(function(q){var key=q[0]+"\n"+q[1];M[key]=q;ord.push(key)});
   g[sk].forEach(function(q){var key=q[0]+"\n"+q[1],loc=own(M,key)?M[key][2]:undefined,known=own(s.m,key)?s.m[key]:undefined,lf=loc===undefined?undefined:fp(loc),dirty=lf!==known;
    if(!q[2]){if(loc!==undefined&&!dirty){delete M[key];diff=true}delete s.m[key];return}
    var v=q[3],rf=fp(v);if(rf===known)return;   /* это мы сами и отправили */
    if(loc===undefined){M[key]=[q[0],q[1],v];ord.push(key);diff=true}
    else if(lf!==rf){var n=dirty?merge(q[0],q[1],loc,v,!!s.f):v;if(fp(n)!==lf){M[key]=[q[0],q[1],n];diff=true}}
    s.m[key]=rf});
   if(diff){var seen={};o.set(sk,join(sk,ord.filter(function(k){if(seen[k]||!own(M,k))return false;seen[k]=1;return true}).map(function(k){return M[k]}),cur));ch.push(sk)}});
  return ch}
 /* что ещё не на сервере */
 function diff(s,get){var put=[],del=[],here={};
  Object.keys(SK).forEach(function(sk){split(sk,get(sk)).forEach(function(q){var key=q[0]+"\n"+q[1];here[key]=1;var f=fp(q[2]);if(s.b&&s.b[key]===f)return;if(s.m[key]!==f)put.push([q[0],q[1],q[2],f])})});
  Object.keys(s.m).forEach(function(key){if(!here[key])del.push([key.slice(0,key.indexOf("\n")),key.slice(key.indexOf("\n")+1)])});
  return {put:put,del:del}}

 function run(o){
  var s=load(o.uid),ep=epoch(),res={got:0,sent:0,fresh:false,changed:[]},rounds=0,firstTop=null;
  function alive(){if(epoch()!==ep||!o.ok(o.uid))throw new Error("switched")}
  /* раздел пропал из памяти телефона целиком (так не бывает, когда человек удаляет сам): не удаляем на сервере, а забираем обратно */
  var lost={};Object.keys(s.m).forEach(function(k){var sk=skOf(k);if(sk!=="cur"&&raw(sk)===null)lost[k]=1});
  if(Object.keys(lost).length){Object.keys(lost).forEach(function(k){delete s.m[k]});s.c=0;s.f=1}
  function pull(){return o.req("GET","/v1/me/own?since="+s.c).then(function(r){alive();
    if(firstTop===null){firstTop=+r.top||0;res.fresh=firstTop===0}
    if((+r.top||0)<s.c){s.c=0;s.m={};s.f=1;s.b={};return pull()}   /* сервер восстановлен из копии: сводим заново */
    res.got+=r.items.length;apply(s,r.items,o).forEach(function(k){if(res.changed.indexOf(k)<0)res.changed.push(k)});s.c=r.cursor;
    if(r.more){save(s);return pull()}s.f=0;save(s)})}
  function push(){if(raw("ob")!=="1")return false;   /* человек ещё не внутри приложения: отправлять нечего */
   var d=diff(s,o.get),Q=[],cur=null,need=false;
   function box(){cur={put:[],del:[],f:[],n:0};Q.push(cur)}
   d.put.forEach(function(q){var n=bytes(JSON.stringify([q[0],q[1],q[2]]));if(n>LIM){s.b=s.b||{};s.b[q[0]+"\n"+q[1]]=q[3];return}if(!cur||cur.n+n>LIM||cur.put.length>=300)box();cur.put.push([q[0],q[1],q[2]]);cur.f.push(q[3]);cur.n+=n});
   d.del.forEach(function(q){if(!cur||cur.put.length+cur.del.length>=380)box();cur.del.push(q)});
   if(!Q.length)return false;
   return Q.reduce(function(p,b){return p.then(function(){if(need)return;return o.req("POST","/v1/me/own",{since:s.c,put:b.put,del:b.del}).then(function(r){alive();
     var bad={};r.stale.concat(r.big).forEach(function(q){bad[q[0]+"\n"+q[1]]=1});
     b.put.forEach(function(q,i){var key=q[0]+"\n"+q[1];if(!bad[key]){s.m[key]=b.f[i];res.sent++}else if(r.big.some(function(z){return z[0]===q[0]&&z[1]===q[1]})){s.b=s.b||{};s.b[key]=b.f[i]}});b.del.forEach(function(q){var key=q[0]+"\n"+q[1];if(!bad[key])delete s.m[key]});
     if(r.cursor===null||r.stale.length)need=true;else s.c=r.cursor;save(s)})})},Promise.resolve()).then(function(){return need})}
  function loop(){return pull().then(push).then(function(need){if(need&&++rounds<4)return loop()})}
  return loop().then(function(){s.t=Date.now();save(s);return res})}

 /* o: {uid, req(method,path,body), get(k), set(k,v), ok(uid)} */
 function sync(o){if(busy){again=true;return busy}
  busy=run(o).then(function(r){busy=null;if(again){again=false;return sync(o)}return r},function(e){busy=null;again=false;throw e});return busy}
 function unsent(uid,get){var s=load(uid),d=diff(s,get);return d.put.length+d.del.length}
 function info(uid){var s=load(uid),n={};Object.keys(s.m).forEach(function(k){var x=k.slice(0,k.indexOf("\n"));n[x]=(n[x]||0)+1});return {t:s.t||0,n:n}}
 function drop(){try{localStorage.removeItem(KEY)}catch(e){}}
 return {sync:sync,unsent:unsent,info:info,drop:drop,KEYS:Object.keys(SK),_split:split,_join:join,_fp:fp,_merge:merge}
})();
if(typeof module!=="undefined")module.exports=CAB;
