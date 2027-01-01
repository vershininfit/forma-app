// Записывает 18 курсов из courses.js в index.html (window.FORMA_PROGRAMS). Запуск: node tools/programs/build.js
const fs=require('fs'),path=require('path'),F=path.join(__dirname,'../../index.html');
const L=require('./courses.js').map(({mus,...c})=>({...c,desc:c.pitch,mus,_mus:mus,tags:[],titles:[],trailer:''}));
let s=fs.readFileSync(F,'utf8');const a=s.indexOf('window.FORMA_PROGRAMS=')+22,b=s.indexOf('</'+'script>',a);
s=s.slice(0,a)+JSON.stringify(L).replace(/</g,'\\u003c')+';'+s.slice(b);fs.writeFileSync(F,s);console.log('курсов:',L.length);
