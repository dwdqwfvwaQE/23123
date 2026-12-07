const dayMs=86400000;
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store',...common,...headers}});
const fail=(msg,status=400)=>{throw Object.assign(new Error(msg),{status})};
const validDate=s=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
function nights(start,end,today){
 if(!validDate(start)||!validDate(end)||start<today||end<=start)fail('Проверьте даты заезда и выезда');
 const count=(Date.parse(end)-Date.parse(start))/dayMs;
 if(count>90)fail('Можно выбрать до 90 ночей за раз');
 return Array.from({length:count},(_,i)=>new Date(Date.parse(start)+i*dayMs).toISOString().slice(0,10));
}
const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
async function verifyPassword(password,config){
 if(typeof config!=='string'||!/^([a-f0-9]{32}):([a-f0-9]{64})$/.test(config))fail('Вход не настроен. Обратитесь к администратору.',503);
 if(typeof password!=='string'||password.length>256)return false;
 const [salt,expected]=config.split(':'),enc=new TextEncoder();
 const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);
 const actual=hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(salt),iterations:100000},key,256));
 let diff=0;for(let i=0;i<64;i++)diff|=actual.charCodeAt(i)^expected.charCodeAt(i);return diff===0;
}
const common={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'SAMEORIGIN','Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
async function handle(req,env){
 const url=new URL(req.url),path=url.pathname;
 if(!path.startsWith('/api/')){
  if(!['GET','HEAD'].includes(req.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  const entry=assets[path==='/'?'/index.html':path==='/admin'||path==='/admin/'?'/admin.html':path];
  if(!Array.isArray(entry))return new Response('Страница не найдена',{status:404});
  return new Response(req.method==='HEAD'?null:Uint8Array.from(atob(entry[1]),c=>c.charCodeAt(0)),{headers:{...common,'Content-Type':entry[0],'Cache-Control':entry[0].startsWith('text/html')?'no-cache': 'public, max-age=3600','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src https://yandex.ru; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'"}});
 }
 const db=env.DB,q=(sql,...args)=>db.prepare(sql).bind(...args),all=async(sql,...args)=>(await q(sql,...args).all()).results;
 const setting=async k=>(await q('SELECT v FROM settings WHERE k=?',k).first())?.v;
 const now=Date.now(),today=new Date(now+3*3600000).toISOString().slice(0,10);
 let b={};
 if(req.method==='POST'){
  if(req.headers.get('Origin')!==url.origin||!req.headers.get('Content-Type')?.startsWith('application/json'))fail('Недопустимый запрос',403);
  const reader=req.body?.getReader();let size=0;const chunks=[];if(reader){while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4000){await reader.cancel();fail('Слишком длинная форма',413)}chunks.push(value)}}
  try{b=JSON.parse(await new Blob(chunks).text())}catch{fail('Некорректный JSON')};if(!b||typeof b!=='object'||Array.isArray(b))fail('Некорректная форма');
 }
 const route=req.method+' '+path;
 const cutoff=now-3600000;
 async function rateLimit(kind,window,limit){
  const ip=req.headers.get('CF-Connecting-IP')||'shared';
  const key='limit:'+kind+':'+hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ip)))+':'+(Math.floor(now/window)*window+window);
  const row=await q("INSERT INTO settings VALUES (?,1) ON CONFLICT(k) DO UPDATE SET v=MIN(CAST(v AS INTEGER)+1,?) RETURNING v",key,limit+1).first();
  await q("DELETE FROM settings WHERE k LIKE 'limit:%' AND CAST(substr(k,-13) AS INTEGER)<=?",now).run();
  if(Number(row.v)>limit)fail('Слишком много попыток. Попробуйте позже.',429);
 }

 if(route==='GET /api/calendar'){
  const [busy,prices,base,holds]=await Promise.all([all('SELECT day FROM occupied WHERE day>=?',today),all('SELECT * FROM rates WHERE day>=?',today),setting('base'),all("SELECT start,end,created FROM stays WHERE status='pending' AND created>? AND end>?",cutoff,today)]);
  const held=[...new Set(holds.flatMap(h=>nights(h.start<today?today:h.start,h.end,today)))];
  return json({today,held,busy:busy.map(x=>x.day),prices:Object.fromEntries(prices.map(x=>[x.day,x.price])),base:base?Number(base):10000,arrival:await setting('arrival')||'14:00',departure:await setting('departure')||'12:00',vk:await setting('vk')||null});
 }
 if(route==='POST /api/request'){
  await rateLimit('request',600000,5);
  if(b.consent!=='on')fail('Подтвердите согласие на обработку данных для заявки');
  const dates=nights(b.start,b.end,today);
  const raw=String(b.contact||'').trim(), digits=raw.replace(/[^0-9]/g,'');
  if(!/^[+0-9 ()-]+$/.test(raw)||!(/^[78][0-9]{10}$/.test(digits)||/^[0-9]{10}$/.test(digits))||/^(.)\1{9}$/.test(digits.slice(-10)))fail('Введите номер телефона с кодом +7');
  const contact='+7'+digits.slice(-10),name=typeof b.name==='string'?b.name.trim():'';
  await q("INSERT OR IGNORE INTO settings VALUES ('base','10000')").run();
  if(!name||name.length>100||contact.length<3||contact.length>160)fail('Укажите имя и контакт для связи');
  const extras=Array.isArray(b.extras)?[...new Set(b.extras.filter(x=>['баня — 10 000 ₽','сап — 5 000 ₽ в сутки'].includes(x)))]:[];
  const extraTotal=(extras.includes('баня — 10 000 ₽')?10000:0)+(extras.includes('сап — 5 000 ₽ в сутки')?5000*dates.length:0);
  const result=await q("INSERT INTO stays(id,start,end,name,contact,total,created) SELECT ?,?,?,?,?,CASE WHEN (SELECT count(*) FROM rates WHERE day>=? AND day<?)=? OR EXISTS(SELECT 1 FROM settings WHERE k='base') THEN (SELECT coalesce(sum(price),0) FROM rates WHERE day>=? AND day<?)+(?-(SELECT count(*) FROM rates WHERE day>=? AND day<?))*coalesce((SELECT CAST(v AS INTEGER) FROM settings WHERE k='base'),0)+? END,? WHERE NOT EXISTS (SELECT 1 FROM occupied WHERE day>=? AND day<?) AND NOT EXISTS (SELECT 1 FROM stays WHERE start<? AND end>? AND created>? AND status='pending')",crypto.randomUUID(),b.start,b.end,name,contact+extras.map(x=>' · '+x).join(''),b.start,b.end,dates.length,b.start,b.end,dates.length,b.start,b.end,extraTotal,now,b.start,b.end,b.end,b.start,cutoff).run();
  if(!result.meta.changes)fail('Даты заняты или такая заявка уже отправлена',409);return json({ok:true});
 }
 const uid='staff';
 const cookie=req.headers.get('Cookie')?.match(/(?:^|; )kama_session=([\w-]+)/)?.[1]||'';
 const authorized=!!(await q('SELECT 1 FROM sessions WHERE token=? AND uid=? AND expires>?',cookie,uid,now).first());
 if(route==='GET /api/auth')return json({authorized});
 if(route==='POST /api/verify'){
  await rateLimit('login',300000,10);
  if(String(b.login||'').trim().toLowerCase()!=='staff'||!await verifyPassword(b.password,env.ADMIN_PASSWORD_HASH))fail('Неверный логин или пароль',403);
  const token=crypto.randomUUID();await db.batch([q('DELETE FROM sessions WHERE expires<=?',now),q('INSERT INTO sessions VALUES (?,?,?)',token,uid,now+3600000)]);
   return json({ok:true},200,{'Set-Cookie':'kama_session='+token+'; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict'});

 }
 if(!authorized)fail('Войдите в кабинет сотрудника',401);
 if(route==='POST /api/logout'){await q('DELETE FROM sessions WHERE token=?',cookie).run();return json({ok:true},200,{'Set-Cookie':'kama_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict'})}
 if(route==='GET /api/manage')return json({now,stays:await all("SELECT * FROM stays WHERE status='pending' OR end>=? ORDER BY created DESC",today),occupied:await all('SELECT * FROM occupied WHERE day>=? ORDER BY day',today)});
 if(route==='POST /api/staff-stay'){
  const name=String(b.name||'').trim(),contact=String(b.contact||'').trim();
  if(!name||name.length>100||contact.length>160)fail('Проверьте имя и контакт гостя');
  if(b.id){
   const result=await q("UPDATE stays SET name=?, contact=? WHERE id=? AND status='confirmed'",name,contact,b.id).run();
   if(!result.meta.changes)fail('Бронь уже изменилась',409);
  }else{
   const days=nights(b.start,b.end,today),id=crypto.randomUUID();
   const rates=await all('SELECT * FROM rates WHERE day>=? AND day<?',b.start,b.end);
   const prices=new Map(rates.map(r=>[r.day,r.price])),base=Number(await setting('base')||10000);
   const total=days.reduce((sum,d)=>sum+(prices.get(d)??base),0);
   let results;try{results=await db.batch([q("INSERT INTO stays SELECT ?,?,?,?,?,?,'confirmed',? WHERE NOT EXISTS (SELECT 1 FROM stays WHERE status='pending' AND created>? AND start<? AND end>?)",id,b.start,b.end,name,contact,total,now,cutoff,b.end,b.start),...days.map(d=>q('INSERT INTO occupied SELECT ?,id FROM stays WHERE id=?',d,id))])}catch{fail('Даты пересекаются с занятой ночью. Выберите другой период.',409)}
   if(!results[0].meta.changes)fail('На эти даты действует резерв гостя. Сначала обработайте заявку.',409);
  }
  return json({ok:true});
 }
 if(route==='POST /api/decision'){
  const stay=await q('SELECT * FROM stays WHERE id=?',b.id).first();if(!stay)fail('Заявка не найдена');
  if(b.action==='cancel'){
   await db.batch([q("UPDATE stays SET status='cancelled' WHERE id=?",b.id),q('DELETE FROM occupied WHERE ref=?',b.id)]);return json({ok:true});
  }
  if(b.action!=='confirm'||stay.status!=='pending')fail('Обновите список заявок');
  const dates=nights(stay.start,stay.end,today);
  let results;try{results=await db.batch([q("UPDATE stays SET status='confirmed' WHERE id=? AND status='pending' AND NOT EXISTS (SELECT 1 FROM stays AS other WHERE other.id<>? AND other.status='pending' AND other.created>? AND other.start<? AND other.end>?)",b.id,b.id,cutoff,stay.end,stay.start),...dates.map(d=>q("INSERT INTO occupied SELECT ?,id FROM stays WHERE id=? AND status='confirmed'",d,b.id))])}catch{fail('Одна из ночей уже занята или заявка изменилась',409)}
  if(!results[0].meta.changes)fail('Заявка изменилась или действует другой резерв',409);
  return json({ok:true});
 }
 if(route==='POST /api/preferences'){
  const time=/^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  if(!time.test(b.arrival)||!time.test(b.departure)||b.departure>=b.arrival)fail('Укажите выезд раньше заезда');
  if(b.vk&&!/^https:\/\/(vk\.com|vk\.ru|vk\.me|vkontakte\.ru)\/[a-zA-Z0-9_?=./&-]+$/.test(b.vk))fail('Введите ссылку на переписку ВКонтакте');
  await db.batch(Object.entries({arrival:b.arrival,departure:b.departure,vk:b.vk||''}).map(([k,v])=>q('INSERT OR REPLACE INTO settings VALUES (?,?)',k,v)));
  return json({ok:true});
 }
 if(route==='POST /api/settings'){
  if(['base','rate'].includes(b.action)&&(!Number.isSafeInteger(b.price)||b.price<1||b.price>1000000))fail('Введите цену в рублях');
  if(b.action==='base'){await q("INSERT OR REPLACE INTO settings VALUES ('base',?)",String(b.price)).run();return json({ok:true})}
  const dates=nights(b.start,b.end,today);
  if(b.action==='block'){let result;try{result=await q("INSERT INTO occupied(day,ref) SELECT column1,'manual' FROM (VALUES "+dates.map(()=>'(?)').join(',')+") WHERE NOT EXISTS (SELECT 1 FROM stays WHERE status='pending' AND created>? AND start<? AND end>?)",...dates,cutoff,b.end,b.start).run()}catch{fail('Диапазон пересекается с занятыми ночами',409)}if(!result.meta.changes)fail('На даты действует резерв гостя',409)}
  else if(b.action==='open')await q("DELETE FROM occupied WHERE ref='manual' AND day>=? AND day<?",b.start,b.end).run();
  else if(b.action==='rate')await db.batch(dates.map(d=>q('INSERT OR REPLACE INTO rates VALUES (?,?)',d,b.price)));
  else if(b.action==='reset')await q('DELETE FROM rates WHERE day>=? AND day<?',b.start,b.end).run();
  else fail('Неизвестное действие');
  return json({ok:true});
 }
 return json({error:'Страница не найдена'},404);
}
export default {async fetch(req,env){try{return await handle(req,env)}catch(e){return json({error:e.status?e.message:'Сервис временно недоступен'},e.status||500)}}};
