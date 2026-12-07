const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const util=require('node:util');
const vm=require('node:vm');
const {JSDOM,VirtualConsole}=require('jsdom');
const root=path.join(__dirname,'..');
const tick=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
async function app(t,seed={},{url='https://example.com/Dsashboard/',fetch}={}){
  const errors=[];const vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e));
  const dom=new JSDOM(fs.readFileSync(path.join(root,'index.html'),'utf8'),{url,runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});
  const w=dom.window;w.fetch=fetch||(async()=>{throw Error('Offline test')});w.HTMLElement.prototype.scrollIntoView=function(){};
  w.TextDecoder=util.TextDecoder;w.TextEncoder=util.TextEncoder;
  for(const [key,value] of Object.entries(seed))w.localStorage.setItem(key,JSON.stringify(value));
  // Separate classic scripts in one context share a global lexical scope, as in the browser.
  const ctx=dom.getInternalVMContext();
  for(const file of ['dashboard-ui.js','app.js','shell.js','comms.js','assistant.js'])new vm.Script(fs.readFileSync(path.join(root,file),'utf8'),{filename:file}).runInContext(ctx);
  await tick(260);
  t.after(async()=>{await tick(20);const captured=[...errors];w.close();assert.deepEqual(captured,[]);});
  return w;
}
const $=(w,sel)=>w.document.querySelector(sel);
async function until(fn,ms=5000){const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await tick(40);}throw Error('Timed out waiting');}

test('home answers attention, actions and resume at first open',async t=>{
  const w=await app(t);
  assert.equal(w.document.documentElement.dataset.route,'home');
  assert.match($(w,'#homeInbox').textContent,/unread/);
  assert.match($(w,'#homeInboxMeta').textContent,/Demo data/);
  assert.ok(w.document.querySelectorAll('#homeBrief .brief-item').length>=3);
  assert.match($(w,'#connCluster').textContent,/Mail/);
  assert.equal($(w,'.rail-item[data-route="home"]').getAttribute('aria-current'),'page');
  assert.ok(!$(w,'#railInboxBadge').hidden);
});

test('routes switch views, keep history and open a thread from its URL',async t=>{
  const w=await app(t,{},{url:'https://example.com/Dsashboard/#/inbox/demo-room'});
  await tick(200);
  assert.equal($(w,'#view-inbox').hidden,false);
  assert.equal($(w,'#view-home').hidden,true);
  assert.match($(w,'#readingPane').textContent,/Groceries \+ rent split/);
  assert.ok($(w,'.thread-row.selected'));
  w.navigate('home');
  assert.equal($(w,'#view-home').hidden,false);
  assert.equal(w.document.title,'Home · WIT Dashboard');
});

test('demo send requires review, sends once, and refuses a draft changed after review',async t=>{
  const w=await app(t);
  w.navigate('inbox','demo-prof');await tick(200);
  w.openReply();
  const body=$(w,'textarea[name="body"]');body.value='Thanks, see you at office hours.';body.dispatchEvent(new w.Event('input',{bubbles:true}));
  w.requestSend('reply:demo-prof');
  assert.ok($(w,'#sendConfirmOverlay').classList.contains('open'));
  assert.match($(w,'#sendConfirmBody').textContent,/okaford@wit\.example/);
  assert.match($(w,'#sendConfirmBody').textContent,/No real email is sent/);
  const first=w.approveSend();const second=w.approveSend(); // double activation
  await first;await second;
  assert.equal(JSON.parse(w.localStorage.getItem('wit_comms_demo')).sent.length,1);
  assert.equal(w.eval('commsDrafts')['reply:demo-prof'].status,'sent');
  await tick(1700);
  // Changing the draft after approval invalidates that approval.
  w.navigate('inbox','demo-room');await tick(200);
  w.openReply();
  const b2=$(w,'textarea[name="body"]');b2.value='Reviewed text';b2.dispatchEvent(new w.Event('input',{bubbles:true}));
  w.requestSend('reply:demo-room');
  w.eval('commsDrafts')['reply:demo-room'].body='Changed after review';
  await w.approveSend();
  assert.equal(JSON.parse(w.localStorage.getItem('wit_comms_demo')).sent.length,1);
  assert.notEqual(w.eval('commsDrafts')['reply:demo-room'].status,'sent');
});

test('failed and ambiguous sends keep the draft and reconcile with the provider',async t=>{
  const w=await app(t,{wit_comms_settings:{provider:'demo',gmailClientId:'',demoFailMode:'fail'}});
  w.composeNew();await tick(50);
  Object.assign(w.eval('commsDrafts').new||w.draftFor('new'),{to:'a@b.example',subject:'Hi',body:'Body'});
  w.requestSend('new');await w.approveSend();
  assert.equal(w.eval('commsDrafts').new.status,'failed');
  assert.equal(w.eval('commsDrafts').new.body,'Body');
  assert.equal(JSON.parse(w.localStorage.getItem('wit_comms_drafts')).new.body,'Body');
  w.eval("commsSettings.demoFailMode='ambiguous'");
  w.requestSend('new');await w.approveSend();
  assert.equal(w.eval('commsDrafts').new.status,'unknown');
  const key=w.eval('commsDrafts').new.sendKey;
  await w.reconcileSend('new');
  assert.equal(w.eval('commsDrafts').new.status,'sent');
  assert.equal(JSON.parse(w.localStorage.getItem('wit_comms_demo')).sent.filter(s=>s.key===key).length,1);
  await tick(1700);
});

test('assistant is off by default and makes no requests',async t=>{
  let calls=0;
  const w=await app(t,{}, {fetch:async url=>{calls++;throw Error('no network');}});
  assert.match($(w,'#assistLog').textContent,/assistant is off/i);
  calls=0; // ignore the weather request made at startup
  await w.assistantAsk('hello');
  assert.equal(calls,0);
  assert.equal(w.eval('aiMessages').length,0);
});

test('demo assistant summarizes the selected thread with a source link and flags injected instructions',async t=>{
  const w=await app(t,{wit_ai_settings:{provider:'demo'}});
  w.navigate('inbox','demo-suspicious');await tick(200);
  w.threadAi('summarize');await until(()=>w.eval('aiMessages').at(-1)?.status==='done');
  const reply=w.eval('aiMessages').at(-1);
  assert.equal(reply.status,'done');
  assert.match(reply.text,/phishing/i);
  assert.ok($(w,'.ctx-chip'));
  assert.ok(w.document.querySelector(`[data-msg="${reply.id}"] .msg-sources a[href="#/inbox/demo-suspicious"]`));
  w.removeContext(0);assert.equal(w.document.querySelectorAll('.ctx-chip').length,0);
});

test('a generated reply is inserted into the editable composer only on request',async t=>{
  const w=await app(t,{wit_ai_settings:{provider:'demo'}});
  w.navigate('inbox','demo-room');await tick(200);
  w.document.getElementById('draftTone').value='formal';
  w.threadAi('draft');await until(()=>w.eval('aiMessages').at(-1)?.status==='done');
  assert.equal(w.eval('commsDrafts')['reply:demo-room'],undefined);
  const reply=w.eval('aiMessages').at(-1);
  w.insertReplyDraft(reply.id);await tick(50);
  assert.match($(w,'textarea[name="body"]').value,/^Dear Sam Rivera,/);
  assert.equal(w.eval('commsDrafts')['reply:demo-room'].status,'editing');
});

test('Claude provider streams over SSE with browser headers, and cancel stops it',async t=>{
  let captured=null;
  const sse=['event: message_start\ndata: {"type":"message_start"}\n\n','event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n','event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" there"}}\n\n','event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n','event: message_stop\ndata: {"type":"message_stop"}\n\n'];
  const fetch=async(url,init)=>{if(!/anthropic/.test(url))throw Error('offline');captured={url,init};let i=0;const enc=new util.TextEncoder();
    return {ok:true,status:200,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{if(init.signal.aborted)throw Object.assign(Error('aborted'),{name:'AbortError'});return i<sse.length?{value:enc.encode(sse[i++]),done:false}:{done:true};}})}};};
  const w=await app(t,{wit_ai_settings:{provider:'anthropic',anthropicModel:'claude-opus-5-5'}},{fetch});
  w.sessionStorage.setItem('wit_ai_token','sk-test');
  await w.assistantAsk('Say hello');
  assert.equal(captured.url,'https://api.anthropic.com/v1/messages');
  assert.equal(captured.init.headers['anthropic-dangerous-direct-browser-access'],'true');
  assert.equal(captured.init.headers['x-api-key'],'sk-test');
  const body=JSON.parse(captured.init.body);
  assert.equal(body.model,'claude-opus-5-5');assert.equal(body.stream,true);assert.equal(body.messages.at(-1).content,'Say hello');
  assert.equal(w.eval('aiMessages').at(-1).text,'Hello there');
  // Keys are never part of backups.
  assert.doesNotMatch(JSON.stringify(w.gatherState()),/sk-test/);
});

test('palette searches commands, dashboard data and loaded mail with an empty state',async t=>{
  const w=await app(t,{wit_todos:[{text:'Pay rent',done:false,cat:'Personal'}]});
  w.openPalette();
  const input=$(w,'#paletteInput');input.value='rent';w.filterPalette();
  const text=$(w,'#paletteList').textContent;
  assert.match(text,/Pay rent/);assert.match(text,/Groceries \+ rent split/);
  assert.match($(w,'#paletteScope').textContent,/demo mail/);
  input.value='zzzz-no-match';w.filterPalette();
  assert.match($(w,'#paletteList').textContent,/No matches/);
  input.value='inbox';w.filterPalette();w.paletteKeydown(new w.KeyboardEvent('keydown',{key:'Enter'}));
  assert.equal(w.location.hash,'#/inbox');
});

test('preferences persist and reduced motion is applied',async t=>{
  const w=await app(t,{wit_ui_prefs:{density:'compact',motion:'reduced',hidePreviews:true,assistOpen:false}});
  const html=w.document.documentElement;
  assert.equal(html.dataset.density,'compact');assert.equal(html.dataset.motion,'reduced');
  assert.equal(html.dataset.previews,'hidden');assert.equal(html.dataset.assist,'closed');
  w.togglePrivacyPreviews();
  assert.equal(JSON.parse(w.localStorage.getItem('wit_ui_prefs')).hidePreviews,false);
  assert.equal($(w,'#privacyToggle').getAttribute('aria-pressed'),'false');
});
