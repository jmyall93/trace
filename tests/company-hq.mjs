import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleAuth } from '../src/auth.js';
import { handleCompanyHq } from '../src/company-hq.js';

const sqlite=new DatabaseSync(':memory:');
sqlite.exec('PRAGMA foreign_keys=ON');
const schema=file=>readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8');
sqlite.exec(schema('0001_initial.sql'));
sqlite.exec("INSERT INTO companies(id,name,trial_ends_at) VALUES('OLD','Old company','2000-01-01');");
sqlite.exec(schema('0002_company_hq.sql'));
const db={
 prepare(sql,args=[]){return {
   bind:(...a)=>db.prepare(sql,a),
   first:async()=>sqlite.prepare(sql).get(...args)??null,
   all:async()=>({results:sqlite.prepare(sql).all(...args)}),
   run:async()=>({meta:{changes:sqlite.prepare(sql).run(...args).changes}})
 }},
 async batch(statements){
   sqlite.exec('BEGIN IMMEDIATE');
   try{const out=[];for(const t of statements)out.push(await t.run());sqlite.exec('COMMIT');return out}
   catch(e){sqlite.exec('ROLLBACK');throw e}
 }
};

const ctx={DB:db},fixturePassword='Fixture-only!a2f45668password', replacement='Fixture-only!new0182password';
const fixtureActor='ops@example.invalid';
const request=(origin,path,method='GET',payload,headers={})=>new Request(origin+path,{method,headers:{'content-type':'application/json',...headers},body:payload===undefined?undefined:JSON.stringify(payload)});
const hq=(method,path,payload,options={})=>handleCompanyHq(request(options.origin??'https://trace.hq.internal',path,method,payload,{'X-Reylex-Actor':options.actor??fixtureActor}),ctx);
const auth=(action,requisition,headers={})=>handleAuth({request:request('https://trace.example.invalid','/api/auth/'+action,requisition===undefined?'GET':'POST',requisition,headers),env:ctx,params:{path:[action]}});
const company=(id,seat_limit)=>({id,name:'HQ '+id,plan:'Pilot',seat_limit,administrator:{name:'Admin',username:'owner',email:'owner@example.invalid',password:fixturePassword}});
const user=(name='Lee')=>({name,username:'technician_'+name,email:name.toLowerCase()+'@example.invalid',role:'member',password:fixturePassword});
const cookie=r=>r.headers.get('Set-Cookie')?.split(';')[0];
const userMe=async session=>(await (await auth('me',undefined,{Cookie:session})).json()).user;
const status=async(expected, r)=>{const a=await r;assert.equal(a.status,expected,JSON.stringify(await a.clone().json()));return a.json()};

await status(404,hq('GET','/companies',undefined,{actor:''}));
await status(404,hq('GET','/companies',undefined,{origin:'https://trace.example.invalid'}));
await status(404,hq('GET','/companies/TRACE/other'));
let r=await status(200,hq('GET','/companies'));
assert.equal(r.companies.find(c=>c.id==='OLD').access_mode,'trial');
r=await status(201,hq('POST','/companies',company('alpha',2)));
assert.equal(r.company.id,'ALPHA');
assert.equal(r.company.active_users,1);
assert.equal(r.company.access_mode,'managed');
await status(201,hq('POST','/companies',company('bravo',1)));
await status(409,hq('POST','/companies',company('Alpha',4)));
assert.equal(sqlite.prepare("SELECT count(*) n FROM users WHERE company_id='ALPHA'").get().n,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM hq_audit WHERE action='company_created'").get().n,2);
const admin=(await status(200,hq('GET','/companies/ALPHA/users'))).users[0];
assert.equal(admin.role,'admin');
assert.equal(admin.active,true);
assert.equal(JSON.stringify(admin).includes('password'),false);
const auth1=await auth('login',{company_id:'alpha',username:'owner',password:fixturePassword});
assert.equal(auth1.status,200);
assert.equal((await userMe(cookie(auth1))).company_id,'ALPHA');

const {user:lee}=await status(201,hq('POST','/companies/ALPHA/users',user()));
assert.equal(lee.role,'member');
await status(409,hq('POST','/companies/ALPHA/users',user('Others')));
await status(409,hq('PATCH','/companies/ALPHA',{seat_limit:1}));
await status(404,hq('PATCH','/companies/BRAVO/users/'+lee.id,{active:false}));
await status(409,hq('PATCH','/companies/ALPHA/users/'+admin.id,{active:false}));
await status(409,hq('PATCH','/companies/ALPHA/users/'+admin.id,{role:'viewer'}));
let session=cookie(await auth('login',{company_id:'ALPHA',username:lee.username,password:fixturePassword}));
assert.equal((await userMe(session)).id,lee.id);
sqlite.prepare("INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES('test-token',?,?)").run(lee.id,'2999-01-01');
await status(200,hq('PATCH','/companies/ALPHA/users/'+lee.id,{password:replacement}));
assert.equal(await userMe(session),null);
assert.equal(sqlite.prepare("SELECT count(*) n FROM password_resets WHERE user_id=?").get(lee.id).n,0);
await status(401,auth('login',{company_id:'ALPHA',username:lee.username,password:fixturePassword}));
session=cookie(await auth('login',{company_id:'ALPHA',username:lee.username,password:replacement}));
assert.equal((await userMe(session)).id,lee.id);
await status(200,hq('PATCH','/companies/ALPHA/users/'+lee.id,{active:false}));
assert.equal(await userMe(session),null);
await status(401,auth('login',{company_id:'ALPHA',username:lee.username,password:replacement}));
await status(200,hq('PATCH','/companies/ALPHA',{name:'Renamed',plan:'Updated',seat_limit:1}));
await status(409,hq('PATCH','/companies/ALPHA/users/'+lee.id,{active:true}));
await status(200,hq('PATCH','/companies/ALPHA',{seat_limit:2}));
await status(200,hq('PATCH','/companies/ALPHA/users/'+lee.id,{active:true}));
assert.equal((await auth('login',{company_id:'ALPHA',username:lee.username,password:replacement})).status,200);

const trial=await auth('trial',{company_id:'TRIAL',username:'owner',email:'trial@example.invalid',password:fixturePassword});
assert.equal(trial.status,201);
assert.equal((await userMe(cookie(trial))).access_mode,'trial');
sqlite.prepare("UPDATE companies SET trial_ends_at='2000-01-01' WHERE id='TRIAL'").run();
assert.equal(await userMe(cookie(trial)),null);
await status(403,auth('login',{company_id:'TRIAL',username:'owner',password:fixturePassword}));
assert.ok(sqlite.prepare("SELECT count(*) n FROM hq_audit WHERE actor=?").get(fixtureActor).n>0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM hq_audit WHERE action LIKE '%password%'").get().n,1);
console.log('TRACE HQ: real provisioning, workspace login, seat limits, tenant checks, session revocation, password replacement and legacy trial expiry passed.');
