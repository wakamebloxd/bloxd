import { upgradeWebSocket } from "@vercel/functions";
import WebSocket from "ws";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const UPSTREAM = "bloxd.io";
const ENTRY = "bloxd.io";
const WS_ORIGIN = "https://bloxd.com";
const SW_PATH = "/__sw.js";

function makeShim(proxyHost) {
  const proxy = proxyHost;
  return `(function(){
  if(typeof self==='undefined'||self.__bloxdShim)return;self.__bloxdShim=true;
  var P=${JSON.stringify(proxy)},U=${JSON.stringify(UPSTREAM)};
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
}

function makeServiceWorker(proxyHost) {
  return `self.addEventListener('install',e=>e.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
var P=${JSON.stringify(proxyHost)},U=${JSON.stringify(UPSTREAM)};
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
}

function makeHtmlInject(shim) {
  return `<script src="https://cdn.jsdelivr.net/npm/eruda"></script>
<script>try{eruda.init();}catch(e){console.error('eruda',e);}</script>
<script>${shim}</script>
<script>if('serviceWorker' in navigator){navigator.serviceWorker.register('${SW_PATH}',{scope:'/'}).catch(e=>console.error('[SW register]',e));}</script>`;
}

function prependShim(source, shim) {
  const match = source.match(/^\s*(['"])use strict\1\s*;?/);
  if (match) {
    return source.slice(0, match[0].length) + "\n" + shim + "\n" + source.slice(match[0].length);
  }
  return shim + "\n" + source;
}

function isValidSubdomain(sub) {
  if (!sub) return true;
  if (sub.length > 240) return false;
  return sub.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
  );
}

function stripHopByHop(headers) {
  for (const name of [
    "host", "connection", "upgrade", "keep-alive", "proxy-connection",
    "transfer-encoding", "te", "trailer", "referer", "accept-encoding"
  ]) headers.delete(name);
}

function applyCors(response, request) {
  const origin = request.headers.get("origin") || `https://${new URL(request.url).host}`;
  response.headers.set("access-control-allow-origin", origin);
  response.headers.set("access-control-allow-credentials", "true");
  response.headers.set(
    "access-control-allow-headers",
    request.headers.get("access-control-request-headers") || "*"
  );
  response.headers.set("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD");
  response.headers.append("vary", "Origin");
  return response;
}

function cleanCookie(cookie) {
  return cookie.replace(/;\s*Domain=[^;]*/gi, "");
}

function splitCookiesFallback(raw) {
  return raw.split(/,\s*(?=[^;,=]+=)/);
}

function collectSetCookies(response) {
  const headers = response.headers;
  if (typeof headers.getSetCookie === "function") {
    const values = headers.getSetCookie();
    if (values?.length) return values;
  }
  const raw = headers.get("set-cookie");
  return raw ? splitCookiesFallback(raw) : [];
}

function buildOutput(response, body) {
  const headers = new Headers(response.headers);
  const cookies = collectSetCookies(response);

  if (cookies.length) {
    headers.delete("set-cookie");
    for (const cookie of cookies) headers.append("set-cookie", cleanCookie(cookie));
  }

  for (const name of [
    "content-encoding", "content-length",
    "cross-origin-embedder-policy", "cross-origin-embedder-policy-report-only",
    "cross-origin-opener-policy", "cross-origin-opener-policy-report-only",
    "cross-origin-resource-policy"
  ]) headers.delete(name);

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function readRequestBody(request) {
  if (["GET", "HEAD"].includes(request.method) || !request.body) return undefined;
  return request.body;
}

async function proxyHttp(request, url, proxyHost, shim) {
  const match = url.pathname.match(/^\/__p\/([^/]*)(\/.*)?$/);
  if (!match) return null;

  const sub = match[1] || "";
  const rest = match[2] || "/";
  if (!isValidSubdomain(sub)) {
    return applyCors(new Response("Invalid upstream subdomain", { status: 400 }), request);
  }

  if (request.method === "OPTIONS") {
    return applyCors(new Response(null, { status: 204 }), request);
  }

  const host = sub ? `${sub}.${UPSTREAM}` : UPSTREAM;
  const target = `https://${host}${rest}${url.search}`;

  const headers = new Headers(request.headers);
  stripHopByHop(headers);
  headers.delete("origin");

  const init = {
    method: request.method,
    headers,
    redirect: "follow"
  };
  const body = await readRequestBody(request);
  if (body !== undefined) {
    init.body = body;
    init.duplex = "half";
  }

  let upstream;
  try {
    upstream = await fetch(target, init);
    console.log("[vercel proxy]", request.method, target, "=>", upstream.status);
  } catch (error) {
    console.error("[vercel proxy upstream error]", target, error);
    const response = Response.json({
      error: "upstream fetch failed",
      target,
      detail: String(error)
    }, { status: 502 });
    return applyCors(response, request);
  }

  const contentType = upstream.headers.get("content-type") || "";
  let bodyOut;

  if (/javascript|ecmascript/i.test(contentType)) {
    bodyOut = prependShim(await upstream.text(), shim);
  } else {
    bodyOut = upstream.body;
  }

  return applyCors(buildOutput(upstream, bodyOut), request);
}

async function proxyEntry(request, url, proxyHost, shim, serviceWorker) {
  const target = `https://${ENTRY}${url.pathname}${url.search}`;
  const headers = new Headers(request.headers);
  stripHopByHop(headers);

  const init = {
    method: request.method,
    headers,
    redirect: "follow"
  };
  const body = await readRequestBody(request);
  if (body !== undefined) {
    init.body = body;
    init.duplex = "half";
  }

  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    console.error("[entry upstream error]", target, error);
    return new Response("entry upstream error: " + String(error), { status: 502 });
  }

  const contentType = upstream.headers.get("content-type") || "";

  if (/text\/html/i.test(contentType)) {
    let html = await upstream.text();
    const inject = makeHtmlInject(shim);
    html = /<head[^>]*>/i.test(html)
      ? html.replace(/<head([^>]*)>/i, `<head$1>${inject}`)
      : inject + html;

    const output = buildOutput(upstream, html);
    output.headers.delete("content-security-policy");
    output.headers.delete("content-security-policy-report-only");
    return output;
  }

  if (/javascript|ecmascript/i.test(contentType)) {
    return buildOutput(upstream, prependShim(await upstream.text(), shim));
  }

  return buildOutput(upstream, upstream.body);
}

function closeSocket(socket, code, reason) {
  if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) return;
  const validCode = Number.isInteger(code) && code >= 1000 && code <= 4999 &&
    ![1004, 1005, 1006, 1015].includes(code);
  try {
    if (validCode) socket.close(code, String(reason || "").slice(0, 120));
    else socket.close();
  } catch {
    try { socket.terminate(); } catch {}
  }
}

function bridgeWebSocket(clientSocket, request, url) {
  const match = url.pathname.match(/^\/__ws\/([^/]*)(\/.*)?$/);
  if (!match) {
    closeSocket(clientSocket, 1008, "Invalid WebSocket path");
    return;
  }

  const sub = match[1] || "";
  const rest = match[2] || "/";
  if (!isValidSubdomain(sub)) {
    closeSocket(clientSocket, 1008, "Invalid upstream subdomain");
    return;
  }

  const host = sub ? `${sub}.${UPSTREAM}` : UPSTREAM;
  const target = `wss://${host}${rest}${url.search}`;

  const headers = {};
  for (const [name, value] of request.headers.entries()) {
    const lower = name.toLowerCase();
    if ([
      "host", "connection", "upgrade", "origin", "referer",
      "sec-websocket-key", "sec-websocket-version",
      "sec-websocket-extensions", "sec-websocket-protocol",
      "content-length"
    ].includes(lower)) continue;
    headers[name] = value;
  }
  headers.origin = WS_ORIGIN;

  const protocolsHeader = request.headers.get("sec-websocket-protocol");
  const protocols = protocolsHeader
    ? protocolsHeader.split(",").map(value => value.trim()).filter(Boolean)
    : [];

  const options = {
    headers,
    handshakeTimeout: 15000,
    perMessageDeflate: false
  };

  let upstreamSocket;
  try {
    upstreamSocket = protocols.length
      ? new WebSocket(target, protocols, options)
      : new WebSocket(target, options);
  } catch (error) {
    console.error("[Vercel WS create error]", target, error);
    closeSocket(clientSocket, 1011, "Upstream WebSocket error");
    return;
  }

  let opened = false;
  let closed = false;
  let queuedBytes = 0;
  const queue = [];
  const MAX_QUEUE_BYTES = 8 * 1024 * 1024;

  const shutdown = (code, reason, fromClient = false) => {
    if (closed) return;
    closed = true;
    if (fromClient) closeSocket(upstreamSocket, code, reason);
    else closeSocket(clientSocket, code, reason);
  };

  clientSocket.on("message", (data, isBinary) => {
    if (closed) return;
    if (opened && upstreamSocket.readyState === WebSocket.OPEN) {
      upstreamSocket.send(data, { binary: isBinary });
      return;
    }
    const size = data?.byteLength ?? data?.length ?? 0;
    if (queuedBytes + size > MAX_QUEUE_BYTES) {
      shutdown(1009, "Message queue too large");
      return;
    }
    queue.push({ data, isBinary });
    queuedBytes += size;
  });

  clientSocket.on("ping", data => {
    if (upstreamSocket.readyState === WebSocket.OPEN) upstreamSocket.ping(data);
  });
  clientSocket.on("pong", data => {
    if (upstreamSocket.readyState === WebSocket.OPEN) upstreamSocket.pong(data);
  });

  clientSocket.on("close", (code, reason) => shutdown(code, reason?.toString(), true));
  clientSocket.on("error", error => {
    console.warn("[Vercel WS client error]", error);
    shutdown(1011, "Client socket error", true);
  });

  upstreamSocket.on("open", () => {
    opened = true;
    console.log("[Vercel WS connected]", target);
    for (const item of queue) {
      if (clientSocket.readyState !== WebSocket.OPEN) break;
      upstreamSocket.send(item.data, { binary: item.isBinary });
    }
    queue.length = 0;
    queuedBytes = 0;
  });

  upstreamSocket.on("message", (data, isBinary) => {
    if (clientSocket.readyState === WebSocket.OPEN) {
      clientSocket.send(data, { binary: isBinary });
    }
  });

  upstreamSocket.on("ping", data => {
    if (clientSocket.readyState === WebSocket.OPEN) clientSocket.ping(data);
  });
  upstreamSocket.on("pong", data => {
    if (clientSocket.readyState === WebSocket.OPEN) clientSocket.pong(data);
  });

  upstreamSocket.on("close", (code, reason) => {
    console.log("[Vercel WS upstream closed]", code, reason?.toString());
    shutdown(code, reason?.toString());
  });

  upstreamSocket.on("error", error => {
    console.error("[Vercel WS upstream error]", target, error);
    shutdown(1011, "Upstream WebSocket error");
  });
}

async function handleHttp(request) {
  const url = new URL(request.url);
  const proxyHost = url.host;
  const shim = makeShim(proxyHost);
  const serviceWorker = makeServiceWorker(proxyHost);

  if (url.pathname === SW_PATH) {
    return new Response(serviceWorker, {
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "service-worker-allowed": "/",
        "cache-control": "no-store"
      }
    });
  }

  if (url.pathname.startsWith("/__ws/")) {
    return new Response("WebSocket upgrade required", {
      status: 426,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }

  if (url.pathname.startsWith("/__p/")) {
    return proxyHttp(request, url, proxyHost, shim);
  }

  return proxyEntry(request, url, proxyHost, shim, serviceWorker);
}

export function GET(request) {
  const url = new URL(request.url);

  if (url.pathname.startsWith("/__ws/")) {
    return upgradeWebSocket(clientSocket => {
      bridgeWebSocket(clientSocket, request, url);
    });
  }

  return handleHttp(request);
}

export function HEAD(request) {
  return handleHttp(request);
}

export function POST(request) {
  return handleHttp(request);
}

export function PUT(request) {
  return handleHttp(request);
}

export function PATCH(request) {
  return handleHttp(request);
}

export function DELETE(request) {
  return handleHttp(request);
}

export function OPTIONS(request) {
  return handleHttp(request);
}
