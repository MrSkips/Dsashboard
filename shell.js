/* Workspace shell: routes, preferences, settings, connection state and the
   command palette. Domain data stays in app.js; mail in comms.js; AI in assistant.js. */

/* ============ Preferences (persist across reloads) ============ */
const UI_PREF_DEFAULTS = { density:'comfortable', motion:'system', ambient:false, hidePreviews:false, assistOpen:true };
let uiPrefs = Object.assign({}, UI_PREF_DEFAULTS, load('wit_ui_prefs', {}));
const reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

function saveUiPrefs(){ localStorage.setItem('wit_ui_prefs', JSON.stringify(uiPrefs)); }
function resolvedMotion(){
  if(uiPrefs.motion === 'reduced') return 'reduced';
  if(uiPrefs.motion === 'full') return 'full';
  return reducedMotionQuery && reducedMotionQuery.matches ? 'reduced' : 'full';
}
function applyUiPrefs(){
  const root = document.documentElement;
  root.dataset.density = uiPrefs.density;
  root.dataset.motion = resolvedMotion();
  root.dataset.ambient = uiPrefs.ambient ? 'on' : 'off';
  root.dataset.previews = uiPrefs.hidePreviews ? 'hidden' : 'shown';
  root.dataset.assist = uiPrefs.assistOpen ? 'open' : 'closed';
  const privacy = document.getElementById('privacyToggle');
  if(privacy){
    privacy.setAttribute('aria-pressed', String(!!uiPrefs.hidePreviews));
    privacy.title = uiPrefs.hidePreviews ? 'Show message previews' : 'Hide message previews';
  }
  const assist = document.getElementById('assistToggle');
  if(assist) assist.setAttribute('aria-expanded', String(!!uiPrefs.assistOpen));
}
function setUiPref(key, value){
  uiPrefs[key] = value;
  saveUiPrefs();
  applyUiPrefs();
  if(key === 'hidePreviews' && typeof renderComms === 'function') renderComms();
}
function togglePrivacyPreviews(){
  setUiPref('hidePreviews', !uiPrefs.hidePreviews);
  announce(uiPrefs.hidePreviews ? 'Message previews hidden' : 'Message previews shown');
}
reducedMotionQuery?.addEventListener?.('change', applyUiPrefs);
applyUiPrefs();

/* Screen-reader announcements: one short message, never per streamed token. */
function announce(message){
  const el = document.getElementById('srAnnounce');
  if(!el) return;
  el.textContent = '';
  setTimeout(()=>{ el.textContent = message; }, 30);
}

/* Brief one-time accent per browser session; never blocks interaction. */
(function bootAccent(){
  try{
    if(sessionStorage.getItem('wit_booted')) return;
    sessionStorage.setItem('wit_booted','1');
  }catch{ return; }
  document.documentElement.classList.add('first-load');
  setTimeout(()=>document.documentElement.classList.remove('first-load'), 900);
})();
document.addEventListener('visibilitychange', ()=>{
  document.documentElement.classList.toggle('tab-hidden', document.hidden);
});

/* ============ Routes: #/home, #/inbox, #/inbox/<thread>, #/assistant ============ */
const ROUTES = ['home','inbox','assistant'];
const ROUTE_TITLES = {home:'Home', inbox:'Inbox', assistant:'Assistant'};
const routeHooks = [];
let currentRoute = {name:'home', param:''};
function parseRoute(hash){
  const parts = String(hash || '').replace(/^#\/?/,'').replace(/\?.*$/,'').split('/');
  const name = ROUTES.includes(parts[0]) ? parts[0] : 'home';
  return {name, param: name === 'inbox' && parts[1] ? decodeURIComponent(parts.slice(1).join('/')) : ''};
}
function onRoute(fn){ routeHooks.push(fn); }
function routeHref(name, param){ return '#/' + name + (param ? '/' + encodeURIComponent(param) : ''); }
function navigate(name, param, {replace=false}={}){
  const href = routeHref(name, param);
  if(location.hash === href){ renderRoute(true); return; }
  if(replace) history.replaceState(null, '', href);
  else history.pushState(null, '', href);
  renderRoute(true);
}
function ensureRoute(name){ if(currentRoute.name !== name) navigate(name); }
function renderRoute(userInitiated){
  const previous = currentRoute;
  currentRoute = parseRoute(location.hash);
  document.documentElement.dataset.route = currentRoute.name;
  document.querySelectorAll('.view').forEach(view=>{ view.hidden = view.dataset.view !== currentRoute.name; });
  document.querySelectorAll('.rail-item[data-route], .mobile-nav [data-route]').forEach(link=>{
    if(link.dataset.route === currentRoute.name) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  document.title = ROUTE_TITLES[currentRoute.name] + ' · WIT Dashboard';
  placeAssistantPanel();
  routeHooks.forEach(fn=>{ try{ fn(currentRoute, previous); }catch(error){ console.error(error); } });
  if(userInitiated && previous.name !== currentRoute.name){
    const heading = document.querySelector(`#view-${currentRoute.name} h2[tabindex="-1"]`);
    heading?.focus({preventScroll:true});
  }
}
window.addEventListener('hashchange', ()=>renderRoute(true));
window.addEventListener('popstate', ()=>renderRoute(true));

/* The assistant lives in the side rail on wide screens and in its own view otherwise.
   Moving the same node keeps the conversation, draft input and scroll intact. */
const wideQuery = window.matchMedia ? window.matchMedia('(min-width: 1180px)') : null;
function assistantDocked(){ return !!(wideQuery && wideQuery.matches) && currentRoute.name !== 'assistant'; }
function placeAssistantPanel(){
  const panel = document.getElementById('assistPanel');
  if(!panel) return;
  const target = assistantDocked() ? document.getElementById('assistRail') : document.getElementById('view-assistant');
  if(target && panel.parentElement !== target) target.appendChild(panel);
}
wideQuery?.addEventListener?.('change', placeAssistantPanel);
function toggleAssistantRail(force){
  const open = typeof force === 'boolean' ? force : !uiPrefs.assistOpen;
  if(!(wideQuery && wideQuery.matches)){
    if(open) navigate('assistant'); else if(currentRoute.name === 'assistant') history.back();
    return;
  }
  setUiPref('assistOpen', open);
  if(open) setTimeout(()=>document.getElementById('assistInput')?.focus(), 30);
  else document.getElementById('assistToggle')?.focus();
}
/* Open the assistant wherever it fits on this screen, then run fn. */
function revealAssistant(){
  if(wideQuery && wideQuery.matches){
    if(!uiPrefs.assistOpen) setUiPref('assistOpen', true);
  } else if(currentRoute.name !== 'assistant'){
    navigate('assistant');
  }
}

/* ============ Connection state chips ============ */
const connections = {};
function setConnection(id, info){
  const before = connections[id] ? connections[id].state + connections[id].label : '';
  connections[id] = Object.assign({order:9}, info);
  renderConnections(before !== info.state + info.label ? id : null);
}
function renderConnections(changedId){
  const el = document.getElementById('connCluster');
  if(!el) return;
  const online = navigator.onLine !== false;
  const items = Object.entries(connections).sort((a,b)=>a[1].order-b[1].order);
  el.innerHTML = (online ? '' : '<span class="conn-chip" data-state="error"><i aria-hidden="true"></i>Offline</span>') +
    items.map(([id,c])=>`<button type="button" class="conn-chip${id===changedId?' cue':''}" data-state="${esc(c.state)}" title="${esc(c.title||'')}" onclick="${c.action?esc(c.action):'openSettings()'}"><i aria-hidden="true"></i><span class="conn-name">${esc(c.name)}</span> <span class="conn-label">${esc(c.label)}</span></button>`).join('');
}
window.addEventListener('online', ()=>{ renderConnections(); if(typeof refreshInbox==='function') refreshInbox(); });
window.addEventListener('offline', ()=>renderConnections());

function setInboxBadge(count){
  for(const id of ['railInboxBadge','mobileInboxBadge']){
    const el = document.getElementById(id);
    if(!el) continue;
    const text = count > 99 ? '99+' : String(count);
    if(!count){ el.hidden = true; el.textContent = ''; continue; }
    if(el.textContent !== text){
      el.textContent = text;
      el.classList.remove('cue'); void el.offsetWidth; el.classList.add('cue');
    }
    el.hidden = false;
    el.setAttribute('aria-label', `${count} unread`);
  }
}

/* ============ Settings ============ */
const settingsSections = [];
function registerSettings(section){ settingsSections.push(section); }
function openSettings(sectionId){
  renderSettings();
  showOverlay('settingsOverlay');
  if(sectionId) document.getElementById('settings-'+sectionId)?.querySelector('input,select,button')?.focus();
}
function closeSettings(){ hideOverlay('settingsOverlay'); }
function renderSettings(){
  const body = document.getElementById('settingsBody');
  if(!body) return;
  body.innerHTML = settingsSections.map(section=>`<section class="settings-section" id="settings-${section.id}" aria-labelledby="settings-${section.id}-title"><h3 id="settings-${section.id}-title">${esc(section.title)}</h3><div class="settings-content" data-section="${section.id}"></div></section>`).join('');
  settingsSections.forEach(section=>section.render(body.querySelector(`[data-section="${section.id}"]`)));
}
function settingsRadio(name, label, options, value, onchange){
  return `<fieldset class="seg-field"><legend>${esc(label)}</legend><div class="seg">${options.map(([v,text])=>`<label><input type="radio" name="${name}" value="${esc(v)}" ${v===value?'checked':''} onchange="${onchange}"><span>${esc(text)}</span></label>`).join('')}</div></fieldset>`;
}
registerSettings({id:'appearance', title:'Appearance and motion', render(el){
  el.innerHTML =
    settingsRadio('prefDensity','Density',[['comfortable','Comfortable'],['compact','Compact']],uiPrefs.density,"setUiPref('density',this.value)") +
    settingsRadio('prefMotion','Motion',[['system','Match system'],['full','Full'],['reduced','Reduced']],uiPrefs.motion,"setUiPref('motion',this.value)") +
    `<label class="check-row"><input type="checkbox" ${uiPrefs.ambient?'checked':''} onchange="setUiPref('ambient',this.checked)"> Scan-line texture behind panels <span class="hint">Decorative. Never drawn over text and paused in hidden tabs.</span></label>` +
    `<p class="hint">Reduced motion keeps colour and state changes but removes movement. Your operating system setting is ${reducedMotionQuery && reducedMotionQuery.matches ? '<b>reduce motion</b>' : 'standard motion'}.</p>`;
}});
registerSettings({id:'privacy', title:'Privacy', render(el){
  el.innerHTML =
    `<label class="check-row"><input type="checkbox" ${uiPrefs.hidePreviews?'checked':''} onchange="setUiPref('hidePreviews',this.checked)"> Hide message previews <span class="hint">For an always-on screen. Also on the eye button in the top bar.</span></label>` +
    `<p class="hint">Dashboard data, drafts, and assistant history stay in this browser. Backups and encrypted sync never include mail tokens or AI keys.</p>`;
}});

/* ============ Command palette: commands, tools, pinned links, data, mail ============ */
const NAV_COMMANDS = [
  {label:'Go to Home', keywords:'dashboard start today', action:()=>navigate('home'), hint:'View'},
  {label:'Go to Inbox', keywords:'mail email messages communications', action:()=>navigate('inbox'), hint:'View · M'},
  {label:'Go to Assistant', keywords:'ai chat claude ollama ask', action:()=>{ revealAssistant(); setTimeout(()=>document.getElementById('assistInput')?.focus(),30); }, hint:'View · .'},
  {label:'Compose new message', keywords:'email write new mail draft', action:()=>{ navigate('inbox'); setTimeout(()=>typeof composeNew==='function' && composeNew(),0); }, hint:'Inbox'},
  {label:'Daily brief', keywords:'summary today attention', action:()=>{ navigate('home'); setTimeout(()=>document.getElementById('homeBriefTitle')?.scrollIntoView({block:'center'}),0); }, hint:'Home'},
  {label:'Open Settings', keywords:'preferences density motion privacy provider', action:()=>openSettings(), hint:'Settings'},
  {label:'Hide or show message previews', keywords:'privacy screen', action:togglePrivacyPreviews, hint:'Privacy'},
];
let paletteFlat = [];
function paletteScore(text, q){
  const t = text.toLowerCase();
  if(!q) return 1;
  if(t.startsWith(q)) return 100 - Math.min(t.length, 60) / 10;
  if(new RegExp('\\b' + q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).test(t)) return 70;
  if(t.includes(q)) return 40;
  const words = q.split(/\s+/).filter(Boolean);
  if(words.length > 1 && words.every(w=>t.includes(w))) return 30;
  return 0;
}
function markMatch(text, q){
  const safe = esc(text);
  if(!q) return safe;
  const i = text.toLowerCase().indexOf(q);
  if(i < 0) return safe;
  return esc(text.slice(0,i)) + '<mark>' + esc(text.slice(i, i+q.length)) + '</mark>' + esc(text.slice(i+q.length));
}
function buildPaletteGroups(q){
  const groups = [];
  const rank = (items, limit)=>items.map(item=>({item, score: Math.max(paletteScore(item.label,q), q && item.keywords ? paletteScore(item.keywords,q) * .8 : 0)}))
    .filter(x=>x.score > 0).sort((a,b)=>b.score-a.score).slice(0, limit).map(x=>x.item);
  groups.push({title:'Go to', items: rank(NAV_COMMANDS, q ? 6 : 4)});
  groups.push({title:'Tools', items: rank(PALETTE_COMMANDS.map(c=>({label:c.label, action:c.action, hint:'Tool'})), q ? 8 : 6)});
  if(q){
    groups.push({title:'Pinned links', items: rank(links.map(l=>({label:l.label || l.url, keywords:l.url, hint:'Link', action:()=>{ const url = safeUrl(l.url); if(url) window.open(url,'_blank','noopener'); }})), 4)});
    groups.push({title:'Dashboard', items: collectSearchResults(q).map(r=>({label:r.title, hint:r.type, action:r.action}))});
    if(typeof commsSearch === 'function') groups.push({title: typeof commsScopeLabel === 'function' ? commsScopeLabel() : 'Mail', items: commsSearch(q).slice(0,6)});
  }
  return groups.filter(g=>g.items.length);
}
function filterPalette(){
  const input = document.getElementById('paletteInput');
  const q = input.value.trim().toLowerCase();
  const groups = buildPaletteGroups(q);
  paletteFlat = groups.flatMap(g=>g.items);
  paletteFiltered = paletteFlat;
  paletteActiveIdx = 0;
  renderPaletteList(groups, q);
  const scope = document.getElementById('paletteScope');
  if(scope){
    const mail = typeof commsScopeLabel === 'function' ? commsScopeLabel() : '';
    scope.textContent = q ? `Searching commands, dashboard data${mail ? ', ' + mail.toLowerCase() : ''}` : 'Type to search commands, dashboard items and loaded mail';
  }
}
let paletteGroupsCache = [];
let paletteQueryCache = '';
function renderPaletteList(groups, q){
  if(groups){ paletteGroupsCache = groups; paletteQueryCache = q || ''; }
  const el = document.getElementById('paletteList');
  const input = document.getElementById('paletteInput');
  if(!paletteFlat.length){
    el.innerHTML = `<div class="palette-empty"><b>No matches for “${esc(paletteQueryCache)}”.</b><span>Try a command name like “budget”, a task, or a sender. Press Enter in the dashboard search to search the web.</span></div>`;
    input?.removeAttribute('aria-activedescendant');
    return;
  }
  let index = 0;
  el.innerHTML = paletteGroupsCache.map(group=>`<div class="palette-group" role="group" aria-label="${esc(group.title)}"><div class="palette-group-title" aria-hidden="true">${esc(group.title)}</div>${group.items.map(item=>{
    const i = index++;
    return `<div class="palette-item ${i===paletteActiveIdx?'active':''}" id="paletteOpt${i}" role="option" aria-selected="${i===paletteActiveIdx}" data-idx="${i}" onmousemove="setPaletteActive(${i})" onclick="runPaletteCommand(${i})"><span class="palette-label">${markMatch(item.label, paletteQueryCache)}</span>${item.hint?`<span class="palette-hint">${esc(item.hint)}</span>`:''}</div>`;
  }).join('')}</div>`).join('');
  input?.setAttribute('aria-activedescendant', 'paletteOpt' + paletteActiveIdx);
}
function setPaletteActive(i){
  if(i === paletteActiveIdx) return;
  document.getElementById('paletteOpt'+paletteActiveIdx)?.classList.remove('active');
  document.getElementById('paletteOpt'+paletteActiveIdx)?.setAttribute('aria-selected','false');
  paletteActiveIdx = i;
  const next = document.getElementById('paletteOpt'+i);
  next?.classList.add('active'); next?.setAttribute('aria-selected','true');
  next?.scrollIntoView({block:'nearest'});
  document.getElementById('paletteInput')?.setAttribute('aria-activedescendant','paletteOpt'+i);
}
function runPaletteCommand(i){
  const cmd = paletteFlat[i];
  if(!cmd) return;
  closePalette();
  cmd.action();
}
function paletteKeydown(e){
  if(e.key === 'ArrowDown'){ e.preventDefault(); setPaletteActive(Math.min(paletteFlat.length-1, paletteActiveIdx+1)); }
  else if(e.key === 'ArrowUp'){ e.preventDefault(); setPaletteActive(Math.max(0, paletteActiveIdx-1)); }
  else if(e.key === 'Home' && e.ctrlKey){ e.preventDefault(); setPaletteActive(0); }
  else if(e.key === 'End' && e.ctrlKey){ e.preventDefault(); setPaletteActive(paletteFlat.length-1); }
  else if(e.key === 'Enter'){ e.preventDefault(); runPaletteCommand(paletteActiveIdx); }
  else if(e.key === 'Escape'){ e.preventDefault(); closePalette(); }
}

/* Extra shortcuts; ignored while typing, like the existing ones. */
document.addEventListener('keydown', e=>{
  const tag = (e.target.tagName || '').toLowerCase();
  if(tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
  if(e.metaKey || e.ctrlKey || e.altKey) return;
  if(document.querySelector('.modal-overlay.open')) return;
  if(e.key === 'm'){ navigate('inbox'); }
  else if(e.key === '.'){ e.preventDefault(); toggleAssistantRail(); }
});

renderConnections();
renderRoute(false);
