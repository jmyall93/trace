import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleAuth } from './auth.js';
import { handleReylexIdentity } from './reylex-id.js';
import { handleCompanyHq } from './company-hq.js';

// Only a same-account Cloudflare Service Binding targets this entrypoint.
// Public HTTP continues to use the default export, with no HQ routes.
export class CompanyHQ extends WorkerEntrypoint {
  fetch(request) { return handleCompanyHq(request, this.env); }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/reylex/')) return handleReylexIdentity(request,env);
    if (url.pathname.startsWith('/api/auth/')) {
      const path = url.pathname.slice('/api/auth/'.length).split('/').filter(Boolean);
      return handleAuth({request, env, params:{path}});
    }
    if (url.pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({error:'Not found'}), {
        status:404, headers:{'Content-Type':'application/json','Cache-Control':'no-store'}
      });
    }
    // Cloudflare Workers Static Assets serves the unchanged TRACE UI.
    return env.ASSETS.fetch(request);
  }
};
