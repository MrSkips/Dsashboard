const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

async function setup(t){
  const {createGateway,pairingLink}=await import(pathToFileURL(path.join(__dirname,'..','local-ai','gateway.mjs')).href);
  const seen=[];
  const upstream=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{
    seen.push({method:req.method,url:req.url,body:body?JSON.parse(body):null});
    if(req.url==='/api/chat'){res.writeHead(200,{'content-type':'application/x-ndjson'});res.write('{"message":{"content":"Hi"}}\n');res.end('{"done":true}\n');}
    else{res.writeHead(200,{'content-type':'application/json'});res.end('{"models":[{"name":"gemma4:26b"}]}');}
  });});
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  const cfg={port:0,ollama:`http://127.0.0.1:${upstream.address().port}`,token:'secret-token',origins:['https://mrskips.github.io'],defaultContext:16384,keepAlive:'30m',dashboard:'https://mrskips.github.io/Dsashboard/',publicUrl:'https://pc.example.ts.net'};
  const gw=createGateway(cfg);
  await new Promise(r=>gw.listen(0,'127.0.0.1',r));
  t.after(()=>{gw.close();upstream.close();});
  const base=`http://127.0.0.1:${gw.address().port}`;
  return {base,seen,cfg,pairingLink};
}
const auth={Authorization:'Bearer secret-token',Origin:'https://mrskips.github.io'};

test('gateway requires the token and only forwards allowed routes',async t=>{
  const {base,seen}=await setup(t);
  assert.equal((await fetch(base+'/health')).status,200);
  assert.equal((await fetch(base+'/api/tags')).status,401);
  assert.equal((await fetch(base+'/api/tags',{headers:{Authorization:'Bearer wrong-token!'}})).status,401);
  const ok=await fetch(base+'/api/tags',{headers:auth});
  assert.equal(ok.status,200);assert.equal((await ok.json()).models[0].name,'gemma4:26b');
  for(const [method,p] of [['POST','/api/pull'],['DELETE','/api/delete'],['POST','/api/create'],['POST','/api/generate']])
    assert.equal((await fetch(base+p,{method,headers:auth,body:method==='POST'?'{}':undefined})).status,404,p);
  assert.equal(seen.length,1);
});

test('gateway CORS allows only the dashboard origin, including private-network preflight',async t=>{
  const {base}=await setup(t);
  const pre=await fetch(base+'/api/chat',{method:'OPTIONS',headers:{Origin:'https://mrskips.github.io','Access-Control-Request-Method':'POST','Access-Control-Request-Private-Network':'true'}});
  assert.equal(pre.status,204);
  assert.equal(pre.headers.get('access-control-allow-origin'),'https://mrskips.github.io');
  assert.equal(pre.headers.get('access-control-allow-private-network'),'true');
  assert.match(pre.headers.get('access-control-allow-headers'),/authorization/);
  const evil=await fetch(base+'/api/tags',{headers:{...auth,Origin:'https://evil.example'}});
  assert.equal(evil.status,403);assert.equal(evil.headers.get('access-control-allow-origin'),null);
});

test('gateway streams chat and fills context and keep-alive defaults',async t=>{
  const {base,seen}=await setup(t);
  const r=await fetch(base+'/api/chat',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({model:'gemma4:26b',messages:[],options:{temperature:0.2}})});
  assert.equal(r.status,200);
  assert.equal(await r.text(),'{"message":{"content":"Hi"}}\n{"done":true}\n');
  assert.deepEqual(seen[0].body.options,{num_ctx:16384,temperature:0.2});
  assert.equal(seen[0].body.keep_alive,'30m');
  assert.equal((await fetch(base+'/api/chat',{method:'POST',headers:auth,body:'not json'})).status,400);
});

test('pairing link carries the public address and token in the URL fragment only',async t=>{
  const {cfg,pairingLink}=await setup(t);
  const link=pairingLink(cfg);
  assert.match(link,/^https:\/\/mrskips\.github\.io\/Dsashboard\/#\/assistant\?connect=/);
  const info=JSON.parse(Buffer.from(link.split('connect=')[1],'base64url').toString());
  assert.deepEqual(info,{u:'https://pc.example.ts.net',t:'secret-token'});
});
