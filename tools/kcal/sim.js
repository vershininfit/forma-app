// Загрузка модели FKCAL и каталога упражнений прямо из index.html (то, что реально работает в приложении).
const fs=require('fs'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
const fr=JSON.parse(html.match(/var FRAMES=(\{.*?\});\s*\n/s)[1].replace(/<\\\//g,'</'));
const code=fr.work.slice(fr.work.indexOf('/*KCAL_BEGIN*/'),fr.work.indexOf('/*KCAL_END*/'));
global.FKCAL=new Function(code+';return FKCAL')();
const i=html.indexOf('var FCAT='),CAT=JSON.parse(html.slice(i+9,html.indexOf('\n',i)).replace(/;\s*$/,''));
const BY={};CAT.forEach(c=>BY[c.id]=c);
const find=q=>{const c=CAT.find(c=>!c.hid&&c.n.toLowerCase().includes(q.toLowerCase()))||CAT.find(c=>c.n.toLowerCase().includes(q.toLowerCase()));if(!c)throw new Error('нет '+q);return c};
module.exports={CAT,BY,find,FKCAL:global.FKCAL};
if(require.main===module){const cnt={};CAT.forEach(c=>{const k=FKCAL.cls(c);(cnt[k]=cnt[k]||[]).push(c.n)});for(const k in cnt)console.log(k,cnt[k].length)}
