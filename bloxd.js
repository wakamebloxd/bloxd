// ============================================================
// worker.js  v8  PROXY 注入 + SW body arrayBuffer
// ============================================================
const PROXY='ここに自分のworkerのURLを入れる',UPSTREAM='bloxd.io',ENTRY='bloxd.io',SW_PATH='/__sw.js';
const WS_ORIGIN='https://bloxd.com';

const SHIM=`(function(){
  if(typeof self==='undefined'||self.__bloxdShim)return;self.__bloxdShim=true;
  var P=${JSON.stringify(PROXY)},U=${JSON.stringify(UPSTREAM)};
  var httpRe=/^https?:\\/\\/([a-z0-9-]+\\.)?bloxd\\.io/i;
  var wsRe=/^wss?:\\/\\/([a-z0-9-]+\\.)?bloxd\\.io/i;
  function build(u,isWs){try{
    var s=String(u);if(!(isWs?wsRe:httpRe).test(s))return null;
    var url=new URL(s);var sub=url.hostname===U?'':url.hostname.slice(0,-(U.length+1));
    if(isWs){var p=url.protocol==='wss:'?'wss:':'ws:';return p+'//'+P+'/__ws/'+sub+url.pathname+url.search;}
    return url.protocol+'//'+P+'/__p/'+sub+url.pathname+url.search+url.hash;
  }catch(e){return null;}}
  function urlOf(x){try{return typeof x==='string'?x:(x&&x.url)||String(x);}catch(e){return '?';}}

  if(typeof WebSocket!=='undefined'){
    var N=WebSocket;
    function W(u,p){var t=build(u,true)||u;if(t!==u)console.log('[shim WS]',u,'->',t);
      var ws=p===undefined?new N(t):new N(t,p);
      ws.addEventListener('open',function(){console.log('[WS open]',t);});
      ws.addEventListener('error',function(e){console.error('[WS error]',t,e);});
      ws.addEventListener('close',function(e){console.warn('[WS close]',t,'code',e.code,'reason',e.reason);});
      return ws;}
    W.prototype=N.prototype;['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){W[k]=N[k];});
    self.WebSocket=W;
  }

  if(typeof fetch!=='undefined'){
    var F=fetch;
    self.fetch=function(input){
      var a=Array.prototype.slice.call(arguments);
      var method='GET';
      try{if(a[1]&&a[1].method)method=a[1].method;else if(input&&input.method)method=input.method;}catch(e){}

      try{
        if(typeof input==='string'||input instanceof URL){
          var t=build(input,false);
          if(t){console.log('[shim fetch '+method+']',String(input),'->',t);a[0]=t;}
        }else if(input&&input.url){
          var t2=build(input.url,false);
          if(t2){
            console.log('[shim fetch '+method+']',input.url,'->',t2);
            try{a[0]=new Request(t2,input);}
            catch(re){
              console.warn('[shim fetch] new Request failed, fallback:',re);
              var init={method:input.method,headers:input.headers,mode:input.mode,
                        credentials:input.credentials,cache:input.cache,redirect:input.redirect,
                        referrer:input.referrer,integrity:input.integrity};
              if(input.body&&input.bodyUsed===false)init.body=input.body;
              a=[t2,init];
            }
          }
        }
      }catch(e){console.error('[shim] build err',e);}

      var p=F.apply(self,a);
      return p.then(function(r){
        if(!r.ok)console.warn('[shim fetch status]',urlOf(a[0]),r.status,r.statusText);
        else console.log('[shim fetch ok]',urlOf(a[0]),r.status);
        return r;
      },function(e){
        console.error('[shim fetch FAIL]',urlOf(a[0]),'name='+(e&&e.name),'msg='+(e&&e.message),e);
        throw e;
      });
    };
  }

  if(typeof XMLHttpRequest!=='undefined'){
    var XO=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(m,u){
      var a=Array.prototype.slice.call(arguments);
      try{var t=build(u,false);if(t){console.log('[shim xhr '+m+']',String(u),'->',t);a[1]=t;}}catch(e){}
      return XO.apply(this,a);
    };
  }
})();`;

const SW_SRC=`self.addEventListener('install',e=>e.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
var P=${JSON.stringify(PROXY)},U=${JSON.stringify(UPSTREAM)};
var re=/^https?:\\/\\/([a-z0-9-]+\\.)?bloxd\\.io/i;
self.addEventListener('fetch',function(ev){
  var u=ev.request.url;
  if(!re.test(u))return;
  var url=new URL(u);
  var sub=url.hostname===U?'':url.hostname.slice(0,-(U.length+1));
  var t=url.protocol+'//'+P+'/__p/'+sub+url.pathname+url.search;
  ev.respondWith((async function(){
    var init={method:ev.request.method,headers:new Headers(ev.request.headers),redirect:'follow',credentials:'include'};
    if(ev.request.method!=='GET'&&ev.request.method!=='HEAD'){
      try{init.body=await ev.request.clone().arrayBuffer();}
      catch(e){console.error('[SW body read err]',u,e);}
    }
    try{
      var r=await fetch(t,init);
      console.log('[SW]',init.method,t,'=>',r.status);
      return r;
    }catch(e){
      console.error('[SW fetch err]',init.method,t,e);
      return new Response('SW proxy err: '+String(e),{status:502,
        headers:{'content-type':'text/plain','access-control-allow-origin':'*'}});
    }
  })());
});`;

const HTML_INJECT=`<script src="https://cdn.jsdelivr.net/npm/eruda"></script>
<script>try{eruda.init();}catch(e){console.error('eruda',e);}</script>
<script>${SHIM}</script>
<script>if('serviceWorker' in navigator){navigator.serviceWorker.register('${SW_PATH}',{scope:'/'});}</script>`;

function prependShim(t){var m=t.match(/^\s*(['"])use strict\1\s*;?/);
  if(m)return t.slice(0,m[0].length)+'\n'+SHIM+'\n'+t.slice(m[0].length);return SHIM+'\n'+t;}

function cors(o,r){
  o.headers.set('access-control-allow-origin',r.headers.get('origin')||('https://'+PROXY));
  o.headers.set('access-control-allow-credentials','true');
  o.headers.set('access-control-allow-headers',r.headers.get('access-control-request-headers')||'*');
  o.headers.set('access-control-allow-methods','GET, POST, PUT, PATCH, DELETE, OPTIONS');
  o.headers.delete('content-encoding');
  o.headers.delete('content-length');
}

function cleanCookie(c){return /;\s*Domain=/i.test(c)?c.replace(/;\s*Domain=[^;]*/gi,''):c;}
function splitCookiesFallback(raw){return raw.split(/,\s*(?=[^;,=]+=)/);}
function collectSetCookies(resp){
  const h=resp.headers;
  if(typeof h.getSetCookie==='function'){const l=h.getSetCookie();if(l&&l.length)return l;}
  const raw=h.get('set-cookie');return raw?splitCookiesFallback(raw):[];
}

function buildOutput(resp,body){
  const outHeaders=new Headers(resp.headers);
  const cookies=collectSetCookies(resp);
  if(cookies.length){
    outHeaders.delete('set-cookie');
    for(const c of cookies)outHeaders.append('set-cookie',cleanCookie(c));
  }
  outHeaders.delete('content-encoding');
  outHeaders.delete('content-length');
  outHeaders.delete('cross-origin-embedder-policy');
  outHeaders.delete('cross-origin-embedder-policy-report-only');
  outHeaders.delete('cross-origin-opener-policy');
  outHeaders.delete('cross-origin-opener-policy-report-only');
  outHeaders.delete('cross-origin-resource-policy');
  return new Response(body,{status:resp.status,statusText:resp.statusText,headers:outHeaders});
}

export default {
  async fetch(req){
    const url=new URL(req.url);

    if(url.pathname===SW_PATH){
      return new Response(SW_SRC,{headers:{
        'content-type':'application/javascript; charset=utf-8',
        'service-worker-allowed':'/',
        'cache-control':'no-store'
      }});
    }

    const m=url.pathname.match(/^\/__(p|ws)\/([^/]*)(\/.*)?$/);
    if(m){
      const kind=m[1],sub=m[2],rest=m[3]||'/';
      const host=sub?sub+'.'+UPSTREAM:UPSTREAM;
      const proto=url.protocol==='https:'?'https:':'http:';
      const target=proto+'//'+host+rest+url.search;

      if(req.method==='OPTIONS'){
        const out=new Response(null,{status:204});
        cors(out,req);
        return out;
      }

      const h=new Headers(req.headers);
      h.delete('host');
      h.delete('referer');

      if(kind==='ws'||req.headers.get('upgrade')==='websocket'){
        h.set('origin',WS_ORIGIN);
        try{return await fetch(target,{method:req.method,headers:h});}
        catch(e){console.error('[WS upstream err]',target,String(e));
          return new Response('WS upstream error: '+String(e),{status:502});}
      }

      h.delete('origin');
      const init={method:req.method,headers:h,redirect:'follow',credentials:'include'};
      if(!['GET','HEAD'].includes(req.method)&&req.body)init.body=req.body;

      let resp;
      try{
        resp=await fetch(target,init);
        console.log('[worker]',req.method,target,'=>',resp.status);
      }catch(e){
        console.error('[worker] upstream err',req.method,target,String(e));
        const out=new Response(JSON.stringify({error:'upstream fetch failed',target,detail:String(e)}),
          {status:502,headers:{'content-type':'application/json'}});
        cors(out,req);
        return out;
      }

      const ct=resp.headers.get('content-type')||'';
      let body;
      if(ct.includes('javascript')||ct.includes('ecmascript'))body=prependShim(await resp.text());
      else body=resp.body;
      const out=buildOutput(resp,body);
      cors(out,req);
      return out;
    }

    const upstream='https://'+ENTRY+url.pathname+url.search;
    const h=new Headers(req.headers);
    h.delete('host');
    h.set('accept-encoding','identity');
    const init={method:req.method,headers:h,redirect:'follow'};
    if(!['GET','HEAD'].includes(req.method)&&req.body)init.body=req.body;

    let resp;
    try{resp=await fetch(upstream,init);}
    catch(e){return new Response('entry upstream error: '+String(e),{status:502});}

    const ct=resp.headers.get('content-type')||'';

    if(ct.includes('text/html')){
      let body=await resp.text();
      body=/<head[^>]*>/i.test(body)
        ? body.replace(/<head([^>]*)>/i,'<head$1>'+HTML_INJECT)
        : HTML_INJECT+body;
      const out=buildOutput(resp,body);
      out.headers.delete('content-security-policy');
      out.headers.delete('content-security-policy-report-only');
      return out;
    }

    if(ct.includes('javascript')||ct.includes('ecmascript')){
      const body=prependShim(await resp.text());
      return buildOutput(resp,body);
    }

    return buildOutput(resp,resp.body);
  }
};
