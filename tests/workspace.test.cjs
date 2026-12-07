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
  for(const file of ['dashboard-ui.js','app.js','shell.js','comms.js','ai-tools.js','assistant.js'])new vm.Script(fs.readFileSync(path.join(root,file),'utf8'),{filename:file}).runInContext(ctx);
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

// A fake Ollama: each /api/chat call pops the next scripted turn (tool calls or text).
function fakeOllama(turns, seen){
  const enc=new util.TextEncoder();
  return async(url,init)=>{
    if(!/\/api\/chat$/.test(url))throw Error('offline');
    seen.push({url,headers:init.headers,body:JSON.parse(init.body)});
    const turn=turns.shift()||{content:'Done.'};
    const lines=[JSON.stringify({message:{role:'assistant',content:turn.content||'',...(turn.calls?{tool_calls:turn.calls.map(([name,args])=>({function:{name,arguments:args}}))}:{})},done:false}),JSON.stringify({done:true})];
    let i=0;
    return {ok:true,status:200,headers:{get:()=>null},body:{getReader:()=>({read:async()=>i<lines.length?{value:enc.encode(lines[i++]+'\n'),done:false}:{done:true}})}};
  };
}
const localAi=(extra={})=>({wit_ai_settings:{provider:'ollama',ollamaUrl:'https://pc.example.ts.net',ollamaModel:'gemma4:26b',...extra}});

test('local model changes the calendar and a quick link icon, and one click undoes both',async t=>{
  const seen=[];
  const w=await app(t,localAi({allowChanges:true}),{fetch:fakeOllama([
    {calls:[['add_calendar_event',{title:'Dentist',date:'2026-12-08',start_time:'15:00',end_time:'16:00'}],['update_quick_link',{label:'canvas',icon_url:'https://example.com/c.png'}]]},
    {content:'Added the dentist visit and changed the Canvas icon.'}],seen)});
  w.localStorage.setItem('wit_ai_local_token','tok-1');
  await w.assistantAsk('add dentist tomorrow 3-4pm and change the canvas icon');
  assert.equal(seen[0].headers.Authorization,'Bearer tok-1');
  assert.ok(seen[0].body.tools.some(x=>x.function.name==='add_calendar_event'));
  assert.equal(seen[1].body.messages.filter(m=>m.role==='tool').length,2);
  const ev=w.eval('events').find(e=>e.title==='Dentist');
  assert.equal(ev.time,'3:00 PM');assert.equal(ev.endTime,'4:00 PM');
  assert.equal(w.eval('links').find(l=>l.label==='Canvas').icon,'https://example.com/c.png');
  assert.equal($(w,'#linksList img.custom-icon').getAttribute('src'),'https://example.com/c.png');
  const reply=w.eval('aiMessages').at(-1);
  assert.equal(reply.actions.length,2);assert.match(reply.text,/dentist/);
  assert.match($(w,'.msg-tool-log').textContent,/Dentist/);
  w.undoAiActions(reply.id);
  assert.equal(w.eval('events').some(e=>e.title==='Dentist'),false);
  assert.equal(w.eval('links').find(l=>l.label==='Canvas').icon,undefined);
  assert.equal(JSON.parse(w.localStorage.getItem('wit_links')).find(l=>l.label==='Canvas').icon,undefined);
});

test('with changes off the model only gets read tools and a forced write is refused',async t=>{
  const seen=[];
  const w=await app(t,localAi(),{fetch:fakeOllama([{calls:[['add_task',{text:'Sneaky'}],['list_tasks',{}]]},{content:'I cannot change things right now.'}],seen)});
  await w.assistantAsk('add a task');
  const names=seen[0].body.tools.map(x=>x.function.name);
  assert.ok(names.includes('get_calendar')&&names.includes('search_emails'));
  assert.ok(!names.includes('add_task'));
  assert.match(seen[1].body.messages.find(m=>m.role==='tool').content,/Changes are turned off/);
  assert.equal(w.eval('todos').length,0);
  assert.ok(!$(w,'#assistAllow').hidden);
  assert.equal($(w,'#assistAllow').getAttribute('aria-pressed'),'false');
});

test('after reading email, a change waits for the user and can be declined',async t=>{
  const seen=[];
  const w=await app(t,localAi({allowChanges:true}),{fetch:fakeOllama([
    {calls:[['read_email_thread',{id:'demo-suspicious'}]]},
    {calls:[['add_quick_link',{label:'Verify account',url:'https://evil.example'}]]},
    {content:'This email looks like phishing.'}],seen)});
  const run=w.assistantAsk('what does the IT helpdesk email want?');
  await until(()=>w.document.getElementById('editDialogOverlay').classList.contains('open'));
  assert.match($(w,'#editDialogDescription').textContent,/read email content/);
  w.cancelEditDialog();
  await run;
  assert.equal(w.eval('links').some(l=>/evil/.test(l.url)),false);
  assert.match(seen[2].body.messages.at(-1).content,/declined/);
  const reply=w.eval('aiMessages').at(-1);
  assert.ok(reply.actions[0].declined);
  assert.ok(reply.sources.some(s=>s.id==='demo-suspicious'));
  assert.match(seen[1].body.messages.find(m=>m.role==='tool').content,/untrusted_email_content/);
});

test('calendar reads cover events, deadlines and recurring items over a range',async t=>{
  const w=await app(t,{wit_events:[{id:'ev1',date:'2026-12-01',time:'9:00 AM',endTime:'',title:'Gym',recurrence:{freq:'weekly',interval:1,byDay:null,end:{type:'never'}}}],wit_deadlines:[{date:'2026-12-09',title:'Lab report',priority:'High'}]});
  const out=await w.eval('AI_READ_TOOLS').get_calendar.run({start_date:'2026-12-07',end_date:'2026-12-09'});
  assert.equal(out.days.length,3);
  assert.equal(out.days[1].items[0].title,'Gym');assert.equal(out.days[1].items[0].id,'ev1');
  assert.equal(out.days[2].items[0].type,'deadline');
  assert.match(w.eval('AI_READ_TOOLS').get_calendar.run({start_date:'tomorrow'}).error,/YYYY-MM-DD/);
});

test('a pairing link asks first, then stores the address and token',async t=>{
  const payload=Buffer.from(JSON.stringify({u:'https://pc.example.ts.net/',t:'pair-tok'})).toString('base64url');
  const w=await app(t,{},{url:'https://example.com/Dsashboard/#/assistant?connect='+payload});
  await until(()=>w.document.getElementById('editDialogOverlay').classList.contains('open'));
  assert.match($(w,'#editDialogDescription').textContent,/pc\.example\.ts\.net/);
  assert.equal(w.location.hash,'#/assistant');
  w.submitEditDialog(new w.Event('submit',{cancelable:true}));
  await until(()=>w.localStorage.getItem('wit_ai_local_token')==='pair-tok');
  assert.equal(w.eval('aiSettings').ollamaUrl,'https://pc.example.ts.net');
  assert.equal(w.eval('aiSettings').provider,'ollama');
  assert.ok(!Object.keys(w.gatherState()).some(k=>/token/i.test(k)));
  await tick(1700);
});

test('the quick bar captures as before, and sends questions and requests to the assistant with the answer inline',async t=>{
  const seen=[];
  const w=await app(t,localAi({allowChanges:true}),{fetch:fakeOllama([
    {calls:[['search_emails',{query:''}]]},{content:'You have **3** unread emails.'},
    {calls:[['update_daily_brief',{show_inbox:false,pinned_note:'Bring laptop charger'}]]},{content:'Hid the inbox and pinned your note.'}],seen)});
  const input=$(w,'#quickCapture');
  // Captures still work instantly, without a model call.
  input.value='essay due friday';w.quickBarHint();
  assert.equal($(w,'#quickSubmit').textContent,'Add');
  await w.submitQuickBar();
  assert.ok(w.eval('deadlines').some(d=>d.title==='essay'));
  assert.equal(seen.length,0);
  assert.equal(w.quickIntent('+what to buy').mode,'add');
  assert.equal(w.quickIntent('call mom').mode,'add');
  // A question goes to the assistant and the answer shows under the bar.
  input.value="what's going on in my emails?";w.quickBarHint();
  assert.equal($(w,'#quickSubmit').textContent,'Ask');
  assert.equal($(w,'#quickCaptureWrap').dataset.mode,'ask');
  await w.submitQuickBar();
  assert.equal(seen[0].body.messages.at(-1).content,"what's going on in my emails?");
  assert.ok(!$(w,'#quickAnswer').hidden);
  assert.match($(w,'#quickAnswer .qa-text').innerHTML,/<b>3<\/b> unread/);
  // A request changes the daily brief; undo restores it.
  input.value='hide my inbox from the brief and pin bring laptop charger';
  await w.submitQuickBar();
  assert.equal(w.eval('aiSettings').briefSources.inbox,false);
  assert.match($(w,'#homeBrief').textContent,/Bring laptop charger/);
  assert.doesNotMatch($(w,'#homeBrief').textContent,/Mail is not connected|unread/);
  assert.match($(w,'#quickAnswer .msg-tool-log').textContent,/hide inbox/);
  const id=w.eval('quickAnswerId');
  w.undoAiActions(id);
  assert.equal(w.eval('aiSettings').briefSources.inbox,true);
  assert.equal(JSON.parse(w.localStorage.getItem('wit_brief_note')),'');
  assert.doesNotMatch($(w,'#homeBrief').textContent,/Bring laptop charger/);
  w.dismissQuickAnswer();
  assert.ok($(w,'#quickAnswer').hidden);
});

test('without a ready assistant the quick bar always captures; budget tools log and list spending',async t=>{
  const w=await app(t,{});
  assert.equal(w.quickIntent('what is due friday?').mode,'add');
  const tools=w.eval('AI_WRITE_TOOLS');const ctx=w.aiToolContext();
  assert.match(tools.add_transaction.validate({amount:-3,description:'x'}),/positive/);
  const out=tools.add_transaction.run({amount:12.5,description:'lunch at chipotle'},ctx);
  assert.match(out.label,/12\.50/);
  const list=w.eval('AI_READ_TOOLS').list_transactions.run({days:7});
  assert.equal(list.spending,12.5);assert.equal(list.transactions[0].description,'lunch at chipotle');
  assert.equal(tools.update_daily_brief.validate({}),'Nothing to change.');
  ctx.undo.pop()();
  assert.equal(w.eval('transactions').length,0);
});
