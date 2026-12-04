import { issueReylexSession, randomToken } from './auth.js';

const LAUNCH = 'https://reylex-id.jeffmyall6.workers.dev/identity/launch';
const REDEEM = 'https://identity.trace.internal/redeem';
const NAME = '__Host-trace_reylex_pkce';
const CHALLENGE_AGE = 300;
const isVerifier = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x);
const isCode = x => typeof x === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(x);
const isCompany = x => typeof x === 'string' && /^[A-Z0-9_-]{3,40}$/.test(x);
const isUser = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);

const challengeCookie = (v,age) => `${NAME}=${v}; Max-Age=${age}; Path=/; HttpOnly; Secure; SameSite=Lax`;
const noCache = () => new Headers({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
const unavailable = () => new Response('Not found',{status:404,headers:noCache()});

function readVerifier(request){
 const values=(request.headers.get('Cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(NAME+'='));
 const value=values.length===1?values[0].slice(NAME.length+1):null;
 return isVerifier(value)?value:null;
}
async function challenge(value){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
 return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function callbackFailure(status){
 const headers=noCache();
 headers.set('Content-Type','text/plain; charset=utf-8');
 headers.append('Set-Cookie',challengeCookie('',0));
 return new Response(status===503?'REYLEX ID is temporarily unavailable. Start again or use TRACE sign-in.':'REYLEX ID sign-in could not be completed. Start again.',{status,headers});
}

export async function handleReylexIdentity(request,env){
 // Supplying the private binding is the feature activation; prod has no binding.
 const enabled=typeof env.REYLEX_ID?.fetch==='function'&&Boolean(env.DB);
 if(request.method!=='GET')return unavailable();
 const url=new URL(request.url);
 if(url.pathname==='/api/reylex/status'){
  return new Response(JSON.stringify({enabled}),{headers:{...Object.fromEntries(noCache()),'Content-Type':'application/json; charset=utf-8'}});
 }
 if(!enabled)return unavailable();
 if(url.pathname==='/api/reylex/start'){
  const verifier=randomToken();
  const dest=new URL(LAUNCH);
  dest.searchParams.set('product','trace');
  dest.searchParams.set('challenge',await challenge(verifier));
  const headers=noCache();
  headers.set('Location',dest.href);
  headers.append('Set-Cookie',challengeCookie(verifier,CHALLENGE_AGE));
  return new Response(null,{status:303,headers});
 }
 if(url.pathname!=='/api/reylex/callback')return unavailable();
 const codes=url.searchParams.getAll('code'),verifier=readVerifier(request);
 if(codes.length!==1||!isCode(codes[0])||!verifier)return callbackFailure(400);
 try{
  const result=await env.REYLEX_ID.fetch(new Request(REDEEM,{
   method:'POST',redirect:'manual',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({code:codes[0],verifier})
  }));
  if(!result.ok)return callbackFailure(result.status>=500?503:403);
  const identity=await result.json();
  if(!isCompany(identity?.company_id)||!isUser(identity?.user_id))return callbackFailure(403);
  const session=await issueReylexSession(env.DB,identity.company_id,identity.user_id);
  if(!session)return callbackFailure(403);
  const headers=noCache();
  headers.set('Location','/');
  headers.append('Set-Cookie',challengeCookie('',0));
  headers.append('Set-Cookie',session);
  return new Response(null,{status:303,headers});
 }catch{
  return callbackFailure(503);
 }
}
