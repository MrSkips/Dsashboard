#!/usr/bin/env node
/* WIT Dashboard AI gateway.
   Runs on the computer that has the GPU and lets the dashboard, on any of your
   devices, use the Ollama models installed there.

   - Listens on 127.0.0.1 only. Reach it from other devices through a private
     tunnel such as `tailscale serve` (see local-ai/README.md); nothing is opened
     on your Wi-Fi or the internet by this script.
   - Every request needs the access token (Authorization: Bearer …).
   - Only chat and read-only model listing are forwarded. Pulling, deleting,
     copying or creating models is refused.
   - CORS is limited to the dashboard's origins.

   Usage:
     node gateway.mjs            start
     node gateway.mjs --pair     print the pairing link and token, then exit
     node gateway.mjs --rotate   replace the token (paired devices must re-pair)
     node gateway.mjs --url https://pc.tailnet.ts.net   remember the public address for pairing links
*/
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';

export const DEFAULTS = {
  port: 11435,
  ollama: 'http://127.0.0.1:11434',
  dashboard: 'https://mrskips.github.io/Dsashboard/',
  origins: ['https://mrskips.github.io', 'http://127.0.0.1:8787', 'http://localhost:8787'],
  publicUrl: '',
  defaultContext: 16384,
  keepAlive: '30m',
};
const ROUTES = new Map([
  ['GET /api/tags', 'list'], ['GET /api/version', 'list'], ['GET /api/ps', 'list'],
  ['POST /api/show', 'json'], ['POST /api/chat', 'chat'],
]);
const MAX_BODY = 8 * 1024 * 1024; // images for vision models fit; anything larger is refused

export function configDir(){
  return path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'wit-ai-gateway');
}
export function loadConfig(dir = configDir()){
  fs.mkdirSync(dir, {recursive:true});
  const file = path.join(dir, 'config.json');
  let cfg = {};
  try{ cfg = JSON.parse(fs.readFileSync(file, 'utf8')); }catch{}
  cfg = {...DEFAULTS, ...cfg};
  if(!cfg.token){ cfg.token = newToken(); }
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), {mode:0o600});
  return {cfg, file};
}
export function newToken(){ return crypto.randomBytes(24).toString('base64url'); }
function tokenOk(header, token){
  const given = Buffer.from(String(header || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(token);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
export function pairingLink(cfg){
  const payload = Buffer.from(JSON.stringify({u: cfg.publicUrl || `http://127.0.0.1:${cfg.port}`, t: cfg.token})).toString('base64url');
  return `${cfg.dashboard.replace(/#.*$/, '')}#/assistant?connect=${payload}`;
}

export function createGateway(cfg, log = ()=>{}){
  const cors = (req, res)=>{
    const origin = req.headers.origin;
    if(origin && cfg.origins.includes(origin)){
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    return !origin || cfg.origins.includes(origin);
  };
  const send = (res, status, body)=>{
    res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
    res.end(JSON.stringify(body));
  };
  return http.createServer(async (req, res)=>{
    const started = Date.now();
    const url = new URL(req.url, 'http://gateway');
    res.on('finish', ()=>log(`${new Date().toISOString()} ${req.method} ${url.pathname} ${res.statusCode} ${Date.now()-started}ms`));
    const originAllowed = cors(req, res);
    if(req.method === 'OPTIONS'){ res.writeHead(originAllowed ? 204 : 403); return res.end(); }
    if(!originAllowed) return send(res, 403, {error:'This website is not allowed to use the gateway.'});
    if(req.method === 'GET' && url.pathname === '/health') return send(res, 200, {ok:true, service:'wit-ai-gateway'});
    if(!tokenOk(req.headers.authorization, cfg.token)) return send(res, 401, {error:'Missing or wrong access token.'});
    const kind = ROUTES.get(`${req.method} ${url.pathname}`);
    if(!kind) return send(res, 404, {error:'Not available through the gateway.'});

    let body;
    if(req.method === 'POST'){
      const chunks = []; let size = 0;
      for await (const chunk of req){
        size += chunk.length;
        if(size > MAX_BODY) return send(res, 413, {error:'Request too large.'});
        chunks.push(chunk);
      }
      try{ body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
      catch{ return send(res, 400, {error:'Body must be JSON.'}); }
      if(kind === 'chat'){
        body.keep_alive ??= cfg.keepAlive;
        body.options = {num_ctx: cfg.defaultContext, ...(body.options || {})};
      }
    }
    // Cancelling in the browser closes this response; abort Ollama too so the GPU stops.
    const upstreamAbort = new AbortController();
    res.on('close', ()=>{ if(!res.writableFinished) upstreamAbort.abort(); });
    let upstream;
    try{
      upstream = await fetch(cfg.ollama + url.pathname, {method:req.method, signal:upstreamAbort.signal,
        headers: body ? {'Content-Type':'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
    }catch(error){
      if(upstreamAbort.signal.aborted) return;
      return send(res, 502, {error:'Ollama is not running on the host computer.'});
    }
    res.writeHead(upstream.status, {'Content-Type': upstream.headers.get('content-type') || 'application/json', 'Cache-Control':'no-store'});
    if(!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).on('error', ()=>res.destroy()).pipe(res);
  });
}

async function main(){
  const args = process.argv.slice(2);
  const {cfg, file} = loadConfig();
  const persist = ()=>fs.writeFileSync(file, JSON.stringify(cfg, null, 2), {mode:0o600});
  const urlArg = args.indexOf('--url');
  if(urlArg >= 0){ cfg.publicUrl = String(args[urlArg+1] || '').replace(/\/+$/, ''); persist(); console.log('Public address saved:', cfg.publicUrl || '(none)'); }
  if(args.includes('--rotate')){ cfg.token = newToken(); persist(); console.log('New token created. Re-pair your devices.'); }
  if(args.includes('--pair') || args.includes('--rotate') || urlArg >= 0){
    console.log(`\nAddress: ${cfg.publicUrl || '(set one with --url; local only for now)'}\nToken:   ${cfg.token}\n\nOpen this link on a device to connect it:\n${pairingLink(cfg)}\n`);
    return;
  }
  const logFile = path.join(configDir(), 'gateway.log');
  const log = line=>{ if(process.stdout.isTTY) console.log(line); else fs.appendFileSync(logFile, line + '\n'); };
  const server = createGateway(cfg, log);
  server.on('error', error=>{ log(`Could not start: ${error.message}`); process.exit(1); });
  server.listen(cfg.port, '127.0.0.1', ()=>{
    log(`WIT AI gateway on http://127.0.0.1:${cfg.port} → ${cfg.ollama}. Config: ${file}`);
  });
}
if(import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
