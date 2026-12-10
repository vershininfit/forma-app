// Готовит тестовые состояния: state-base (после онбординга), state-live (идёт тренировка), state-tr (тренер + клиент)
const {open,active}=require('./lib');const {runOnb}=require('./onbauto');const fs=require('fs');
const dump=p=>p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).map(k=>[k,localStorage.getItem(k)])));
(async()=>{
 {const {b,p,log}=await open();await runOnb(p,log,false);await p.waitForTimeout(3000);fs.writeFileSync('state-base.json',JSON.stringify(await dump(p)));if(log.length)console.log('ONB LOG',log);await b.close();}
 const base=JSON.parse(fs.readFileSync('state-base.json'));
 {const {b,p}=await open({state:base});let f=await active(p);if(!(await f.getByText('Начать тренировку').first().isVisible().catch(()=>false))){/* день отдыха: старт из «Тренировки» */await f.locator('button.tab').nth(1).click();await p.waitForTimeout(1300);f=await active(p);await f.getByText('Ваши первые тренировки').first().click();await p.waitForTimeout(900);await f.getByText('Кор: основа').first().click();await p.waitForTimeout(1300);await f.click('#cGo');}else await f.getByText('Начать тренировку').first().click();await p.waitForTimeout(2500);f=await active(p);await f.click('#lAll');await p.waitForTimeout(1500);fs.writeFileSync('state-live.json',JSON.stringify(await dump(p)));await b.close();}
 {/* с 10 дек 2026 вкладки «Тренер» нет: режим тренера включается кодом (проверка по хешу), для теста включаем его прямо в профиле, вкладка «Клиенты» появляется вместо «Питания» */const tb=Object.assign({},base);const pr=JSON.parse(tb['forma.profile']);pr.coach={mode:'coach',code:'',name:''};tb['forma.profile']=JSON.stringify(pr);
 const {b,p}=await open({state:tb});let f=await active(p);await f.locator('button.tab[aria-label="Клиенты"]').click();await p.waitForTimeout(1300);f=await active(p);await f.locator('[data-a="addClient"]').locator('visible=true').first().click();await p.waitForTimeout(900);await f.fill('#clN','Анна QA');await f.getByText('Женский',{exact:true}).click();await f.click('#dOk');await p.waitForTimeout(2000);fs.writeFileSync('state-tr.json',JSON.stringify(await dump(p)));await b.close();}
 console.log('states ready');
})();
