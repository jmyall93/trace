import { hashPassword, randomToken } from './auth.js';

const roles=new Set(['admin','manager','member','viewer','technician','requester']);
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
const err=(error,status=400)=>json({error},status);
const get=(o,k)=>Object.hasOwn(o,k);
const clean=(v,n)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=n?v.trim():null;
const companyId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{3,40}$/.test(v)?v.toUpperCase():null;
const uid=v=>typeof v==='string'&&/^[a-fA-F0-9-]{36}$/.test(v)?v:null;
const validSeats=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=10000;
const validPassword=v=>typeof v==='string'&&v.length>=12&&v.length<=128;
const allowedKeys=(o,keys)=>Object.keys(o).every(k=>keys.has(k));

function parseUser(data, forceAdmin=false){
 if(!data||typeof data!=='object'||Array.isArray(data))return null;
 if(!allowedKeys(data,new Set(['name','email','username','password','role'])))return null;
 const name=clean(data.name,120),email=clean(data.email,254)?.toLowerCase(),username=clean(data.username,40),role=forceAdmin?'admin':data.role;
 if(!name||!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!username||!/^[A-Za-z0-9_-]{3,40}$/.test(username)||!roles.has(role)||!validPassword(data.password))return null;
 return {name,email,username,role,password:data.password};
}

async function body(request){
 // Owner HQ already bounds requests; enforce a second limit at the RPC boundary.
 if(!request.body)return null;
 const reader=request.body.getReader(), decoder=new TextDecoder();
 let length=0,raw='';
 try{
  while(true){
   const part=await reader.read();
   if(part.done)break;
   length+=part.value.byteLength;
   if(length>8192){await reader.cancel();return null}
   raw+=decoder.decode(part.value,{stream:true});
  }
  raw+=decoder.decode();
  const data=JSON.parse(raw);
  return data&&typeof data==='object'&&!Array.isArray(data)?data:null;
 }catch{return null}
}

const companySelect=`SELECT c.id,c.name,c.plan,c.seat_limit,c.access_mode,c.trial_ends_at,c.created_at,
 (SELECT count(*) FROM users u WHERE u.company_id=c.id AND u.active=1) AS active_users
 FROM companies c`;
const userSelect=`SELECT id,company_id,coalesce(name,username) AS name,email,username,role,active,created_at FROM users`;
const userRow=row=>row?{...row,active:Boolean(row.active)}:null;
const audit=(db,actor,action,cid,userId=null)=>db.prepare('INSERT INTO hq_audit(id,actor,action,company_id,user_id) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),actor,action,cid,userId);
const readCompany=(db,id)=>db.prepare(companySelect+' WHERE c.id=?').bind(id).first();
const readUser=(db,cid,id)=>db.prepare(userSelect+' WHERE company_id=? AND id=?').bind(cid,id).first();
async function newUser(db,cid,values){
 const id=crypto.randomUUID(),salt=randomToken(),hash=await hashPassword(values.password,salt);
 const statement=db.prepare('INSERT INTO users(id,company_id,name,username,email,password_salt,password_hash,role,active) VALUES(?,?,?,?,?,?,?,?,1)').bind(id,cid,values.name,values.username,values.email,salt,hash,values.role);
 return {id,statement};
}

export async function handleCompanyHq(request, env){
 // Only the named WorkerEntrypoint invokes this function. The origin and actor
 // validate routing; they are not authentication or public-header trust rules.
 const url=new URL(request.url),actor=clean(request.headers.get('X-Reylex-Actor'),254);
 if(url.origin!=='https://trace.hq.internal'||!actor||url.search)return err('Not found',404);
 const db=env.DB;
 if(!db)return err('TRACE provisioning is not configured.',503);
 const p=url.pathname.split('/');
 if(p[0]!==''||p[1]!=='companies'||p.length>5||p.some((part,i)=>i>0&&!part))return err('Not found',404);
 const method=request.method;
 const cid=p.length>2?companyId(p[2]):null;
 if((p.length>2&&!cid)||(p.length>3&&p[3]!=='users'))return err('Not found',404);
 const userId=p.length===5?uid(p[4]):null;
 if(p.length===5&&!userId)return err('Not found',404);
 try {
  if(p.length===2&&method==='GET'){
   const {results}=await db.prepare(companySelect+' ORDER BY c.id LIMIT 500').all();
   return json({companies:results});
  }
  if(p.length===2&&method==='POST'){
   const data=await body(request);
   if(!data||!allowedKeys(data,new Set(['id','name','plan','seat_limit','administrator'])))return err('Invalid company.');
   const id=companyId(data.id),name=clean(data.name,120),plan=clean(data.plan,40),seats=data.seat_limit,administrator=parseUser(data.administrator,true);
   if(!id||!name||!plan||!validSeats(seats)||!administrator)return err('Company ID, name, plan, 1–10,000 seats, and an administrator with a 12–128 character password are required.');
   const user=await newUser(db,id,administrator);
   // Managed access is explicit and not a claim about subscriptions or billing.
   await db.batch([
    db.prepare("INSERT INTO companies(id,name,plan,seat_limit,trial_ends_at,access_mode) VALUES(?,?,?,?,?,'managed')").bind(id,name,plan,seats,new Date().toISOString()),
    user.statement,audit(db,actor,'company_created',id,user.id)
   ]);
   return json({company:await readCompany(db,id)},201);
  }
  if(!cid)return err('Not found',404);
  const company=await readCompany(db,cid);
  if(!company)return err('Company not found.',404);
  if(p.length===3&&method==='PATCH'){
   const data=await body(request);
   if(!data||!Object.keys(data).length||!allowedKeys(data,new Set(['name','plan','seat_limit'])))return err('Invalid company update.');
   const fields=[],args=[];
   if(get(data,'name')){const v=clean(data.name,120);if(!v)return err('Invalid company name.');fields.push('name=?');args.push(v)}
   if(get(data,'plan')){const v=clean(data.plan,40);if(!v)return err('Invalid plan.');fields.push('plan=?');args.push(v)}
   if(get(data,'seat_limit')){if(!validSeats(data.seat_limit))return err('Invalid seat limit.');fields.push('seat_limit=?');args.push(data.seat_limit)}
   await db.batch([db.prepare('UPDATE companies SET '+fields.join(',')+' WHERE id=?').bind(...args,cid),audit(db,actor,'company_updated',cid)]);
   return json({company:await readCompany(db,cid)});
  }
  if(p.length===4&&method==='GET'){
   const {results}=await db.prepare(userSelect+' WHERE company_id=? ORDER BY username LIMIT 10000').bind(cid).all();
   return json({users:results.map(userRow)});
  }
  if(p.length===4&&method==='POST'){
   const data=parseUser(await body(request));
   if(!data)return err('Name, username, email, valid role and a 12–128 character password are required.');
   const user=await newUser(db,cid,data);
   await db.batch([user.statement,audit(db,actor,'user_created',cid,user.id)]);
   return json({user:userRow(await readUser(db,cid,user.id))},201);
  }
  if(p.length===5&&method==='PATCH'){
   const data=await body(request);
   if(!data||!Object.keys(data).length||!allowedKeys(data,new Set(['role','active','password'])))return err('Invalid user update.');
   const user=await readUser(db,cid,userId);
   if(!user)return err('User not found.',404);
   const fields=[],args=[];
   if(get(data,'role')){if(!roles.has(data.role))return err('Invalid role.');fields.push('role=?');args.push(data.role)}
   if(get(data,'active')){if(typeof data.active!=='boolean')return err('Invalid active status.');fields.push('active=?');args.push(Number(data.active))}
   if(get(data,'password')){
    if(!validPassword(data.password))return err('Use a 12–128 character password.');
    const salt=randomToken(),hash=await hashPassword(data.password,salt);
    fields.push('password_salt=?','password_hash=?');args.push(salt,hash);
   }
   const tx=[db.prepare('UPDATE users SET '+fields.join(',')+' WHERE id=? AND company_id=?').bind(...args,userId,cid)];
   if(get(data,'password')||data.active===false){
    tx.push(db.prepare('DELETE FROM sessions WHERE user_id=?').bind(userId));
    tx.push(db.prepare('DELETE FROM password_resets WHERE user_id=?').bind(userId));
   }
   tx.push(audit(db,actor,get(data,'password')?'password_replaced':'user_updated',cid,userId));
   await db.batch(tx);
   return json({user:userRow(await readUser(db,cid,userId))});
  }
  return err('Not found',404);
 }catch(error){
  const msg=String(error.message??'');
  if(msg.includes('trace_seat_limit_below_active'))return err('Seat limit cannot be below active user count.',409);
  if(msg.includes('trace_seat_limit_reached'))return err('All TRACE seats are allocated.',409);
  if(msg.includes('trace_last_admin'))return err('Keep at least one active administrator.',409);
  if(msg.includes('UNIQUE constraint failed'))return err('Company ID, username, or email already exists in its scope.',409);
  if(/no such (?:table|column)|has no column/.test(msg))return err('TRACE provisioning migration has not been applied.',503);
  return err('TRACE could not complete provisioning.',500);
 }
}
