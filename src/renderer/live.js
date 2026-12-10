/* global S, $, esc, icon, toast, modal, confirmBox, cleanErr, api, timeAgo, trackInstalled, findTrack, joinServer, onlineTabs, renderOnline, refreshAccounts, bikeCheck, queueOpenLink, go */
'use strict';
// ---------- Live online data: the game plugin + your online service ----------
// Servers tab: "Live servers" (with tracks and riders). Friends tab: where friends are, join them.
S.live = { status: null, servers: null, serversErr: null, friends: null, friendsErr: null };

// Render/status events are frequent during file sync. Fetch lists on a clock,
// sharing any in-flight request and leaving time to recover after a failure.
async function refreshLiveList(kind, force = false) {
  const requestKey = `${kind}Request`, nextKey = `${kind}Next`, errorKey = `${kind}Err`;
  if (S.live[requestKey]) return S.live[requestKey];
  if (Date.now() < (S.live[nextKey] || 0) && (!force || S.live[errorKey])) return false;
  S.live[`${kind}Last`] = Date.now();
  S.live[requestKey] = (async () => {
    try {
      S.live[kind] = await api.invoke(`online:${kind}`, force);
      S.live[errorKey] = null;
      S.live[nextKey] = Date.now() + (kind === 'servers' ? 60000 : 15000);
    } catch (e) {
      S.live[errorKey] = cleanErr(e);
      S.live[nextKey] = Date.now() + 30000;
    }
    return true;
  })();
  try { return await S.live[requestKey]; }
  finally { S.live[requestKey] = null; }
}

async function liveStatus(refresh) {
  if (!S.live.status || refresh) S.live.status = await api.invoke(refresh ? 'online:refresh' : 'online:status').catch(() => null);
  return S.live.status;
}
// An account made before Steam sign-in: online features are off until it is verified. Asked once
// per start of CoreMX (Later closes it; Friends keeps a Verify button).
let verifyAsked = false;
function askToVerify() {
  if (verifyAsked || $('#verifyAsk')) return;
  verifyAsked = true;
  const m = modal({
    title: 'Verify your account with Steam', size: 'sm',
    body: `<div id="verifyAsk"><p>CoreMX now confirms accounts with Steam, so nobody can use someone else's Steam ID. Your account was made before this, so <b>online features are off until you verify</b>:</p>
      <ul class="verify-list"><li>Your friends, and which server and track they're on</li><li>Joining friends in one click</li><li>Live servers with CoreMX riders</li><li>Sharing your gear, and seeing friends' gear in game</li><li>The friends leaderboard</li></ul>
      <p class="muted">Steam's own sign-in page opens in your browser; CoreMX never sees your password. Your friends and settings stay.</p></div>`,
    foot: `<span class="grow"></span><button class="btn" data-close>Later</button><button class="btn btn-primary" data-verify-now>${icon('steam')}Verify with Steam</button>`,
  });
  m.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-verify-now]')) return;
    m.close();
    try { S.live.status = await api.invoke('online:signIn'); toast('Verified with Steam', 'ok', 3000); }
    catch (err) { toast(esc(cleanErr(err)), 'err', 6000); }
  });
}

// ---------- Missing gear ----------
document.addEventListener('click', (e) => { if (e.target.closest('[data-missing-open-all]')) openMissingGear(); });
// Gear other riders wear (friends, or riders on your server) that CoreMX couldn't get by itself: their
// CoreMX couldn't send it, and neither its MXB Mods page, the shared catalog nor a search found it.
// The player installs the right mod; CoreMX checks the files that install put in the game, and only
// then shares which page it came from, so other riders get it automatically.
let missingSeen = new Set();
let missingNoticeTimer = null;
let lastMissingNotice = 0;
function noteMissingGear(st) {
  const rows = st?.paintSync?.needsYou || [];
  const fresh = rows.filter((r) => !missingSeen.has(`${r.slot}|${r.name}`.toLowerCase()));
  for (const r of rows) missingSeen.add(`${r.slot}|${r.name}`.toLowerCase());
  if ($('#missingGear')) { drawMissingGear(); return; }
  if (!fresh.length || missingNoticeTimer || Date.now() - lastMissingNotice < 60 * 1000) return;
  // Searches finish at different times. Collect their results so a friend coming online creates
  // one useful notice rather than a stack of one-item popups.
  missingNoticeTimer = setTimeout(() => {
    missingNoticeTimer = null;
    const current = S.live.status?.paintSync?.needsYou || [];
    if (!current.length || $('#missingGear')) return;
    lastMissingNotice = Date.now();
    const label = current.length === 1 ? `<b>CoreMX couldn't find ${esc(current[0].name)}</b>` : `<b>CoreMX couldn't find ${current.length} gear items</b>`;
    toast(`${label}. <button class="btn btn-sm" data-missing-open>Choose them</button>`, 'info', 12000);
    $('#toasts').lastElementChild?.querySelector('[data-missing-open]')?.addEventListener('click', () => openMissingGear());
  }, 1800);
}
const GEAR_ICON = { helmet: 'helmet', helmetPaint: 'helmet', gogglesPaint: 'helmet', bikePaint: 'bike', boots: 'boot', bootsPaint: 'boot', glovesPaint: 'glove' };
function missingRowHtml(r, i) {
  const why = r.find ? findLabel(r.find).replace(/ Find (it|the right one) below\.$/, '') : BOUND.test(r.error || '') ? 'Tied to their account (bought, or locked to them by its creator), so it can\'t be sent. You need your own copy.' : r.error || 'Couldn\'t be sent';
  // Why their CoreMX couldn't send it, in its own words (too big, locked, made for another rider model…).
  const theirs = r.find && r.error && !BOUND.test(r.error) && !/^Too big or locked to send/.test(r.error) ? `<small class="muted" style="display:block">Their CoreMX: ${esc(r.error)}</small>` : '';
  return `<div class="friend-gear-row"><span class="slot-ico">${icon(GEAR_ICON[r.slot] || 'shirt')}</span><div><b>${esc(r.name)}</b><div class="muted">${esc(r.label || r.slot)}${r.riders.length ? ` · worn by ${esc(r.riders.join(', '))}` : ''}</div><small class="sync-warning">${esc(why)}</small>${theirs}${r.paints?.length ? `<small class="muted" style="display:block">Its paint (${esc(r.paints.join(', '))}) needs it too.</small>` : ''}
    <div class="friend-session-actions">${r.source ? `<button class="btn btn-sm" data-missing-post="${i}">${icon('globe')}Open ${esc(r.source.title || 'its MXB Mods page')}</button>` : ''}<button class="btn btn-sm btn-primary" data-missing-find="${i}">${icon('search')}Search Get Mods</button></div></div></div>`;
}
function drawMissingGear() {
  const box = $('#missingGear');
  if (!box) return;
  const rows = S.live.status?.paintSync?.needsYou || [];
  box.innerHTML = rows.length
    ? `<p class="muted">Their CoreMX couldn't send these, and CoreMX couldn't find them on MXB Mods by itself. Install the right mod and they show in your game. CoreMX checks the files the install puts in your game, then remembers that page for every CoreMX rider.</p><div class="friend-gear-list">${rows.map(missingRowHtml).join('')}</div>`
    : '<div class="set-card muted">Nothing missing. Gear other riders wear is installed or on its way.</div>';
}
function openMissingGear() {
  if ($('#missingGear')) return;
  const m = modal({ title: 'Missing gear', body: '<div id="missingGear"></div>', foot: '<span class="grow"></span><button class="btn" data-close>Close</button>' });
  drawMissingGear();
  m.addEventListener('click', (e) => {
    const rows = S.live.status?.paintSync?.needsYou || [];
    const post = e.target.closest('[data-missing-post]'), find = e.target.closest('[data-missing-find]');
    const r = rows[Number((post || find)?.dataset.missingPost ?? (post || find)?.dataset.missingFind)];
    if (!r) return;
    m.close();
    S.othersGearPick = { at: Date.now(), who: r.riders[0] || '' };
    if (post && r.source) openPost({ id: r.source.postId, title: r.source.title, link: r.source.link, image: r.source.image });
    else findMod(r.name);
  });
}

// ---------- CoreMX plugin parts switched off (mxbm_features.json, plugin build 8+) ----------
// Each part checks MX Bikes' code before it runs. After a game update a part whose code moved stays
// off until a CoreMX update; after a crash inside the plugin every part is off until you turn it back on.
const PLUGIN_PART_TEXT = {
  hook: ['Missing-track pop-up and server addresses', 'Join buttons may need an address until it\'s back.'],
  looks: ['Other CoreMX riders\' gear live in your game', 'Gear CoreMX installs while MX Bikes is open shows after a game restart, and the overlay\'s Riders tab stays empty.'],
  rebuild: ['Your rider updating right after an overlay outfit change', 'Outfit changes from the overlay show after you return to the pits or restart.'],
};
S.pluginFeatures = null;
if (typeof window !== 'undefined') {
  api.invoke('plugin:features').then((f) => {
    S.pluginFeatures = f;
    // Switched off since CoreMX last showed it (a game update or a crash while CoreMX was closed).
    if (f && f.off.length && !f.dismissed) { pluginFeaturesPopup(f); api.invoke('plugin:featuresSeen').catch(() => {}); }
  }).catch(() => {});
  api.on('plugin:features', (f) => { S.pluginFeatures = f; if (S.view === 'friends') renderFriends($('#content')); });
  api.on('plugin:featuresNotice', (f) => { S.pluginFeatures = f; pluginFeaturesPopup(f); });
}
function pluginPartsList(f) {
  return `<ul class="plugin-parts">${f.off.map((k) => `<li><b>${esc(PLUGIN_PART_TEXT[k][0])}</b>: off${f[k] === 'crashed' ? ' after a crash' : ' (game updated)'}. <span class="muted">${esc(PLUGIN_PART_TEXT[k][1])}</span></li>`).join('')}</ul>`;
}
function pluginFeaturesLine(f) {
  if (!f || !f.off.length) return '';
  if (f.pending) return 'Turned back on. It starts the next time you open MX Bikes.';
  return f.crashed ? 'MX Bikes crashed inside the CoreMX plugin, so it switched itself off to keep the game stable.'
    : 'MX Bikes updated, and some CoreMX plugin parts don\'t recognise the new game code yet. They switched themselves off; nothing in the game was changed. A CoreMX update brings them back.';
}
// The Friends tab and Settings > Plugins: what's off, with Enable after a crash.
function pluginFeaturesHtml(f, compact = false) {
  if (!f || !f.off.length || f.pending) return '';
  const enable = f.crashed ? `<button class="btn btn-sm btn-primary" data-plugin-enable>${icon('check')}Enable</button>` : '';
  if (compact) return `<div class="fr-banner tip">${icon('alert')}<div><b>${f.crashed ? 'CoreMX plugin switched off after a crash.' : 'MX Bikes updated: live friends\' gear is off.'}</b> ${f.crashed ? 'Friends\' gear and the overlay\'s Riders tab are off until you turn it back on.' : 'Gear installed while the game is open shows after a restart. A CoreMX update brings it back.'}</div>${enable || `<button class="btn btn-sm" data-plugin-why>Why</button>`}</div>`;
  return `<div class="notice ${f.crashed ? 'warn' : 'info'}">${icon(f.crashed ? 'alert' : 'info')}<div>${esc(pluginFeaturesLine(f))}${pluginPartsList(f)}</div>${enable}</div>`;
}
function pluginFeaturesPopup(f) {
  if (!f || !f.off.length || $('#pluginFeaturesPopup')) return;
  const m = modal({
    title: f.crashed ? 'CoreMX plugin switched itself off' : 'MX Bikes updated: plugin parts switched off', size: 'sm',
    body: `<div id="pluginFeaturesPopup"><p>${esc(pluginFeaturesLine(f))}</p>${pluginPartsList(f)}${f.crashed ? '<p class="muted">Turn it back on to try again: it starts the next time you open MX Bikes, and switches itself off again if the game crashes in it again.</p>' : ''}</div>`,
    foot: f.crashed ? '<span class="grow"></span><button class="btn" data-close>Not now</button><button class="btn btn-primary" data-plugin-enable>Enable</button>' : '<span class="grow"></span><button class="btn btn-primary" data-close>OK</button>',
  });
  m.addEventListener('click', (e) => { if (e.target.closest('[data-plugin-enable]')) m.close(); });
}
async function enablePlugin() {
  try {
    S.pluginFeatures = await api.invoke('plugin:enable');
    toast('CoreMX plugin turned back on. It starts the next time you open MX Bikes.', 'ok', 4000);
  } catch (err) { toast(esc(cleanErr(err)), 'err', 6000); }
  if (S.view === 'friends') renderFriends($('#content'));
  if (S.view === 'settings' && S.settingsTab === 'plugins') renderSettings($('#content'));
}
if (typeof document !== 'undefined') document.addEventListener('click', (e) => {
  if (e.target.closest('[data-plugin-enable]')) { e.preventDefault(); enablePlugin(); return; }
  if (e.target.closest('[data-plugin-why]')) { e.preventDefault(); const f = S.pluginFeatures; if (f) { const m = modal({ title: 'CoreMX plugin parts switched off', size: 'sm', body: `<p>${esc(pluginFeaturesLine(f))}</p>${pluginPartsList(f)}`, foot: '<span class="grow"></span><button class="btn btn-primary" data-close>OK</button>' }); void m; } }
});

// ---------- Two PCs on one Steam account (service v32) ----------
// Only one PC publishes presence and gear. A paused PC shows a line at the top; when both PCs are in use
// the rider is asked once per start of CoreMX whether to use this one.
let pcAsked = false;
async function useThisPc() {
  try { S.live.status = await api.invoke('online:useDevice', 'claim'); drawPcBar(S.live.status); toast('Rider and gear sync now use this PC', 'ok', 3000); }
  catch (err) { toast(esc(cleanErr(err)), 'err', 6000); }
}
function drawPcBar(st) {
  const d = st?.service?.connected ? st.service.device : null;
  let bar = $('#pcBar');
  if (!d || d.active || !d.activeName) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'pcBar'; bar.className = 'pc-bar'; document.body.append(bar); }
  const html = `${icon('monitor')}<span>Rider sync is on <b>${esc(d.activeName)}</b></span><button class="btn btn-sm" data-use-pc>Use this PC</button>`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
  if (d.otherInUse && !pcAsked && !$('#pcAsk')) {
    pcAsked = true;
    const m = modal({
      title: 'Use this PC?', size: 'sm',
      body: `<div id="pcAsk"><p>CoreMX is active on <b>${esc(d.activeName)}</b>. Use this PC for your rider and gear sync?</p><p class="muted">Friends then see this PC's bike, gear and server. Nothing is copied between your PCs.</p></div>`,
      foot: `<span class="grow"></span><button class="btn" data-close>Not now</button><button class="btn btn-primary" data-use-pc>Use this PC</button>`,
    });
    m.addEventListener('click', (e) => { if (e.target.closest('[data-use-pc]')) { m.close(); useThisPc(); } });
  }
}
document.addEventListener('click', (e) => { if (e.target.closest('#pcBar [data-use-pc]')) useThisPc(); });

// A line at the top when Steam has an MX Bikes update waiting (Steam's own install record, read on
// this PC): riders on different game versions can have trouble riding together. Checked at start,
// every 5 minutes and when CoreMX comes back to the front. Hidden for that update once dismissed.
let gameUpdateAt = 0;
async function checkGameUpdate(force = false) {
  if (!force && Date.now() - gameUpdateAt < 30 * 1000) return;
  gameUpdateAt = Date.now();
  let st; try { st = await api.invoke('game:updateState'); } catch { return; }
  drawGameUpdateBar(st);
}
function drawGameUpdateBar(st) {
  let bar = $('#gameUpdateBar');
  const key = st && `${st.build}>${st.target || 'new'}`;
  if (!st || !st.needsUpdate || localStorage.getItem('gameUpdateDismissed') === key) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'gameUpdateBar'; bar.className = 'pc-bar game-update-bar'; document.body.append(bar); }
  bar.dataset.key = key;
  const text = st.updating ? 'Steam is updating <b>MX Bikes</b>. Wait for it to finish before you ride.'
    : st.paused ? 'An <b>MX Bikes</b> update is paused in Steam. Resume it before you ride.'
    : '<b>MX Bikes</b> has an update in Steam. Close the game and let Steam update it.';
  const html = `${icon('download')}<span>${text}</span><button class="btn btn-sm" data-game-update-open>Open Steam</button><button class="btn btn-sm btn-ghost btn-icon" data-game-update-hide title="Hide until the next update">${icon('x')}</button>`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
}
document.addEventListener('click', (e) => {
  if (e.target.closest('#gameUpdateBar [data-game-update-open]')) api.invoke('game:openSteamDownloads').catch(() => toast('Open Steam and check Downloads.', 'info', 5000));
  if (e.target.closest('#gameUpdateBar [data-game-update-hide]')) { const bar = $('#gameUpdateBar'); localStorage.setItem('gameUpdateDismissed', bar?.dataset.key || ''); bar?.remove(); }
});
if (typeof window !== 'undefined' && typeof api !== 'undefined') {
  setTimeout(() => checkGameUpdate(true), 3000);
  setInterval(() => checkGameUpdate(true), 5 * 60 * 1000);
  window.addEventListener('focus', () => checkGameUpdate());
}
// Using CoreMX here tells the service this PC is in use (at most once a minute): an idle PC hands over quietly.
let pcUseAt = 0;
function notePcUse() {
  if (Date.now() - pcUseAt < 60 * 1000 || !S.live.status?.service?.connected) return;
  pcUseAt = Date.now();
  api.invoke('online:useDevice', 'use').then((st) => { if (st) { S.live.status = st; drawPcBar(st); } }).catch(() => {});
}
if (typeof window !== 'undefined') for (const ev of ['pointerdown', 'keydown', 'focus']) window.addEventListener(ev, notePcUse, { passive: true });
// Go offline keeps the sign-in: the Offline chip (and Go online) turn online features back on.
async function goBackOnline() {
  try { S.live.status = await api.invoke('online:connect'); toast(S.live.status?.service?.connected ? 'Back online' : 'Sign in with Steam to go online', 'ok', 3000); }
  catch (err) { toast(esc(cleanErr(err)), 'err', 6000); }
  renderRail();
  if (S.view === 'friends' || S.view === 'online') { S.live.friends = null; S.view === 'friends' ? renderFriends($('#content')) : renderOnline($('#content')); }
  if (S.view === 'settings') renderSettings($('#content'));
}

api.on('online:status', (st) => {
  const previous = S.live.status;
  S.live.status = st;
  noteMissingGear(st);
  drawPcBar(st);
  if (!!previous?.service?.offline !== !!st?.service?.offline) renderRail();
  if (st?.service?.connected && st.service.verified === false && !st.service.signingIn) askToVerify();
  const signKey = (x) => JSON.stringify([x?.service?.connected, x?.service?.needsSignIn, x?.service?.signingIn, x?.service?.verified]);
  if (previous && signKey(previous) !== signKey(st) && (S.view === 'friends' || S.view === 'online')) { S.live.friends = null; setTimeout(() => (S.view === 'friends' ? renderFriends($('#content')) : renderOnline($('#content'))), 0); }
  // Hosting while Windows Firewall drops MX Bikes: say so once per hosting session.
  const fw = st?.upnp;
  if (fw?.hosting && fw.firewall?.state === 'blocked' && !S.firewallWarned) {
    S.firewallWarned = true;
    toast(`<b>Windows Firewall is blocking MX Bikes</b>: riders joining your game will time out. Open <b>Settings → Plugins</b> and click <b>Allow MX Bikes</b>.`, 'err', 12000);
  }
  if (!fw?.hosting) S.firewallWarned = false;
  const activeCount = $('#activeUsersCount span');
  if (activeCount) activeCount.textContent = Number.isInteger(st?.service?.activeUsers) ? `${st.service.activeUsers} online` : 'Online —';
  if (S.friendDialog) S.friendDialog.progress();
  if (st?.paintSync?.at && st.paintSync.at !== previous?.paintSync?.at && !st.paintSync.busy) S.friendDialog?.refresh();
  const key = (s) => JSON.stringify([s?.service, s?.plugin, s?.paintSync?.enabled, s?.paintSync?.error, s?.paintSync?.at, s?.paintSync?.friends]);
  if (S.friendsPanel?.body && key(previous) !== key(st)) renderFriends(S.friendsPanel.body);
  const overlay = $('#friendsSyncOverlay'); if (overlay) overlay.innerHTML = friendProgressHtml();
  if (S.view === 'home') drawHome();
  if (S.view !== 'online' && S.view !== 'friends') return;
  if (S.view === 'friends') { if (key(previous) !== key(st)) renderFriends($('#content')); return; }
  if (S.onlineTab === 'servers') { drawYouAreOn(); drawLiveServers(); }
  if (S.onlineTab === 'friends' || S.view === 'friends') {
    if (key(previous) !== key(st)) renderFriends($('#content'));
    else { const overlay = $('#friendsSyncOverlay'); if (overlay) overlay.innerHTML = friendProgressHtml(); }
  }
});

const SESSION_NAMES = ['Waiting', 'Practice', 'Pre-qualifying', 'Qualifying practice', 'Qualifying', 'Warmup', 'Race 1', 'Race 2'];
const sessionLabel = (s) => Number.isInteger(s?.session) && SESSION_NAMES[s.session] ? SESSION_NAMES[s.session] : '';
const trackLabel = (s) => s.trackName || s.trackId || '';
const trackHave = (s) => !!(trackInstalled(s.trackName || '') || trackInstalled(s.trackId || ''));

// Card that sets things up: plugin, then service. Shown until both are done; collapses to a status line after.
// Sign in with Steam: Steam's own page opens in the browser; CoreMX never sees the password.
function signInRowHtml(sv) {
  if (sv.signingIn) return `<div class="live-step">${icon('steam')}<div style="flex:1"><b>${sv.signingIn.confirmed ? 'Steam confirmed your account' : 'Waiting for Steam…'}</b><div class="muted">${sv.signingIn.confirmed ? 'If your browser asks, allow it to open CoreMX.' : "Sign in on Steam's page in your browser. It may already be signed in: then just click Sign In."}</div></div><button class="btn btn-sm btn-ghost" data-act="live-signin-cancel">Cancel</button></div>`;
  return `<div class="live-step">${icon('steam')}<div style="flex:1"><b>Sign in with Steam</b><div class="muted">Friends, live servers and gear sharing use your Steam account. Steam's own sign-in page opens in your browser; CoreMX never sees your password.</div></div><button class="btn btn-sm btn-primary" data-act="live-signin">${icon('steam')}Sign in with Steam</button></div>`;
}
function setupCardHtml(st, where) {
  if (!st) return '';
  const p = st.plugin, sv = st.service;
  const pluginRow = p.needsUpdate
    ? `<div class="live-step"><span style="color:var(--warn)">${icon('alert')}</span><div><b>Game plugin update required</b><div class="muted">The installed plugin is older than this app. Close MX Bikes, update the plugin, then reopen the game to report server sessions.</div></div><button class="btn btn-sm btn-primary" data-act="live-plugin-install">Update plugin</button></div>`
    : p.installed
    ? `<div class="live-step done">${icon('check')}<div><b>Game plugin installed</b><div class="muted">Tells the app which server and track you're on. ${st.game.running ? '' : 'It starts with MX Bikes.'}</div></div><button class="btn btn-sm btn-ghost" data-act="live-plugin-remove">Remove</button></div>`
    : `<div class="live-step">${icon('download')}<div><b>Install the game plugin</b><div class="muted">Optional. It tells CoreMX your server, track and riders, shows friends' gear on them in game, and adds the F8 overlay. It hooks into the game to do this (on your screen only); see what it does in the plugin's README.</div></div>
        ${p.available ? `<button class="btn btn-sm btn-primary" data-act="live-plugin-install">Install</button>` : '<span class="muted" style="font-size:12px">Not built yet</span>'}</div>`;
  const svcRow = !sv.connected && (sv.needsSignIn || sv.signingIn) ? signInRowHtml(sv)
    : sv.connected && sv.verified === false && !sv.signingIn
    ? `<div class="live-step"><span style="color:var(--warn)">${icon('steam')}</span><div style="flex:1"><b>Verify your account with Steam</b><div class="muted">Online as ${esc(sv.name || '')}. Signing in with Steam once confirms this Steam ID is really yours, Online features are off until you do; friends and settings stay.</div></div><button class="btn btn-sm btn-primary" data-act="live-signin">${icon('steam')}Verify with Steam</button></div>`
    : sv.connected && sv.signingIn ? signInRowHtml(sv)
    : sv.connected
    ? `<div class="live-step done">${icon('check')}<div><b>Online${sv.name ? ` as ${esc(sv.name)}` : ''}</b>${sv.error ? `<div style="color:var(--warn)">${esc(sv.error)}</div>` : '<div class="muted">Signed in with your Steam account.</div>'}</div><button class="btn btn-sm btn-ghost" data-act="live-disconnect">Go offline</button></div>`
    : sv.defaultUrl
      ? `<div class="live-step">${icon('globe')}<div style="flex:1"><b>Online features</b><div class="muted">${sv.error ? `<span style="color:var(--warn)">Couldn't reach the online service — it may be offline right now.</span>` : 'Signing in with your Steam account…'}</div></div>
          <button class="btn btn-sm btn-primary" data-act="live-connect">${sv.error ? 'Try again' : 'Go online'}</button></div>`
      : `<div class="live-step">${icon('globe')}<div style="flex:1"><b>Online features aren't set up</b><div class="muted">This copy of the app has no online service built in.</div></div></div>`;
  if (p.installed && !p.needsUpdate && sv.connected && !sv.error && sv.verified !== false && !sv.signingIn && where !== 'friends') return '';
  return `<div class="set-card live-setup"><h3>Live servers & friends</h3>${pluginRow}${svcRow}</div>`;
}

// What stops online features from working, big and at the top of Online and Friends: not signed in
// with Steam, not verified, no game plugin, an old plugin, or MX Bikes started before the plugin.
function setupAlertHtml(st) {
  if (!st) return '';
  const p = st.plugin, sv = st.service, out = [];
  const row = (ico, title, text, button) => `<div class="setup-alert">${icon(ico)}<div><b>${title}</b><span>${text}</span></div>${button || ''}</div>`;
  if (sv.signingIn) out.push(row('steam', sv.signingIn.confirmed ? 'Steam confirmed your account' : 'Waiting for Steam…', sv.signingIn.confirmed ? 'If your browser asks, allow it to open CoreMX.' : "Sign in on Steam's page in your browser.", '<button class="btn btn-sm" data-act="live-signin-cancel">Cancel</button>'));
  else if (!sv.connected && sv.defaultUrl) out.push(row('steam', "You're not signed in with Steam", 'Friends, live servers, gear sharing and other riders in your overlay are off until you sign in. Steam’s own page opens in your browser.', `<button class="btn btn-sm btn-primary" data-act="live-signin">${icon('steam')}Sign in with Steam</button>`));
  else if (sv.connected && sv.verified === false) out.push(row('steam', 'Verify your account with Steam', 'Online features are off until you do. Friends and settings stay.', `<button class="btn btn-sm btn-primary" data-act="live-signin">${icon('steam')}Verify with Steam</button>`));
  if (p.available && !p.installed) out.push(row('alert', "The game plugin isn't installed", `Without it friends can't see which server you're on, riders on your server don't see your gear, and the in-game overlay doesn't work.${st.game.running ? ' Close MX Bikes first.' : ''}`, '<button class="btn btn-sm btn-primary" data-act="live-plugin-install">Install plugin</button>'));
  else if (p.needsUpdate) out.push(row('alert', 'Update the game plugin', st.game.running ? 'Close MX Bikes and CoreMX updates it by itself.' : 'This version of CoreMX comes with a newer plugin.', st.game.running ? '' : '<button class="btn btn-sm btn-primary" data-act="live-plugin-install">Update plugin</button>'));
  else if (p.installed && st.game.running && p.loaded === false) out.push(row('alert', 'Restart MX Bikes to turn on the plugin', 'MX Bikes was already running when the plugin was installed, and the game only loads plugins when it starts. Until then friends can’t see your server and the overlay is off.'));
  return out.join('');
}

// "You're on <server> · <track>" while the plugin reports a session.
function drawYouAreOn() {
  const box = $('#youAreOn');
  if (!box) return;
  const st = S.live.status, pr = st && st.presence;
  if (!pr || !pr.inEvent) { if (box._lastHtml !== '') { box.innerHTML = ''; box._lastHtml = ''; } return; }
  const online = !!pr.server;
  const html = `<div class="set-card live-now"><div class="live-dot"></div><div class="live-now-info">
      <b>${online ? `You're on ${esc(pr.server)}` : 'In a session (the server name appears once you ride out)'}</b>
      <div class="muted">${esc(pr.trackName || pr.trackId)} · ${esc(pr.bikeName || '')}${pr.riders && pr.riders.length > 1 ? ` · ${pr.riders.length} riders` : ''}${pr.session != null && SESSION_NAMES[pr.session] && pr.type === 2 ? ` · ${SESSION_NAMES[pr.session]}` : ''}</div></div>
    ${online && pr.serverAddress ? `<button class="btn btn-sm live-now-copy" data-act="live-copy-link" data-addr="${esc(pr.serverAddress)}">${icon('copy')}Copy join link</button>` : ''}</div>`;
  if (box._lastHtml !== html) { box.innerHTML = html; box._lastHtml = html; }
}

// Friends who are on a server right now, with a one-click Join.
function drawFriendsRiding() {
  const box = $('#friendsRiding'); if (!box) return;
  const live = new Map((S.live.friends || []).map((l) => [l.id, l]));
  const riding = (S.friends || []).map((f, i) => ({ f, i, l: live.get(f.code) })).filter(({ l }) => l && l.status === 'ok' && l.online && (l.server || l.inEvent));
  const html = `<div class="section-title">Friends riding now</div>${riding.length ? `<div class="ride-friends">${riding.map(({ f, i, l }) => `<div class="ride-friend"><span class="fr-av">${friendFace(withPhoto(f))}<span class="fr-dot ride"></span></span>
    <div class="rf-txt"><b>${esc(f.name)}</b><small>${esc(l.server || 'In a session · server shows once on track')}${l.trackName ? ` · ${esc(l.trackName)}` : ''}</small></div>
    ${l.server && l.address ? `<button class="btn btn-sm btn-primary" data-friend-join="${i}">${icon('play')}Join</button>` : ''}</div>`).join('')}</div>`
    : `<div class="side-empty">${icon('users')}<span>${(S.friends || []).length ? 'None of your friends are riding right now.' : 'Add friends to see where they ride.'}</span><button class="btn btn-sm" data-view="friends">Friends</button></div>`}`;
  if (box._lastHtml !== html) { box.innerHTML = html; box._lastHtml = html; }
}
document.addEventListener('click', (e) => { const b = e.target.closest('#friendsRiding [data-view]'); if (b) go(b.dataset.view); });
async function drawLiveServers(refresh) {
  const box = $('#allServers');
  if (!box) return;
  const st = await liveStatus();
  const meta = $('#allSrvMeta');
  const alertBox = $('#onlineAlert'), alertHtml = setupAlertHtml(st);
  // The banners at the top say what to do; the setup card would only repeat them.
  const setup = !alertHtml ? setupCardHtml(st, 'servers') : st && !st.service.connected ? '<div class="set-card muted">Live servers show here once you’re signed in with Steam.</div>' : '';
  if (alertBox && alertBox._lastHtml !== alertHtml) { alertBox.innerHTML = alertHtml; alertBox._lastHtml = alertHtml; }
  if (!st || !st.service.connected) { if (box._lastHtml !== setup) { box.innerHTML = setup; box._lastHtml = setup; } if (meta) meta.textContent = ''; return; }
  await refreshLiveList('servers', refresh);
  if ($('#allServers') !== box) return;
  if (S.live.serversErr) { const html = setup + `<div class="notice danger">${icon('alert')}<div>${esc(S.live.serversErr)}</div></div>`; if (box._lastHtml !== html) { box.innerHTML = html; box._lastHtml = html; } return; }
  const all = S.live.servers?.servers || [];
  S.allSrv.filters ||= { population: 'all', maxPing: '', sort: 'activity' };
  const filters = S.allSrv.filters;
  const q = (S.allSrv.q || '').toLowerCase();
  let xs = all.filter((s) => {
    if (q && !`${s.name} ${trackLabel(s)} ${s.categories.join(' ')}`.toLowerCase().includes(q)) return false;
    const count = s.riders.length, capacity = Number(s.capacity || s.maxPlayers) || 0;
    if (filters.population === 'empty' && count || filters.population === 'populated' && !count || filters.population === 'full' && (!capacity || count < capacity) || filters.population === 'available' && capacity && count >= capacity) return false;
    return !filters.maxPing || s.ping != null && s.ping <= Number(filters.maxPing);
  });
  if (filters.sort === 'ping') xs.sort((a, b) => (a.ping ?? Infinity) - (b.ping ?? Infinity));
  if (meta) meta.innerHTML = `${all.length} live · updated ${esc(timeAgo(S.live.servers?.at))}`;
  // Polling updates lastSeen even when the displayed server list is identical.
  // Keep the existing cards, inputs and images mounted until visible data changes.
  const displayKey = JSON.stringify([setup, S.allSrv.q || '', filters, all.length, xs.map((s) => [
    s.name, s.address, s.hosted, s.addressObserved, trackLabel(s), trackHave(s),
    s.session, s.capacity, s.maxPlayers, s.ping, s.categories, s.riders.length,
  ])]);
  if (box._lastHtml === displayKey) {
    box.querySelectorAll?.('[data-live-seen]').forEach((label) => {
      const server = xs[Number(label.dataset.liveSeen)];
      if (server) label.textContent = timeAgo(server.lastSeen);
    });
    drawFriendsRiding();
    return;
  }
  box._lastHtml = displayKey;
  box.innerHTML = `${setup}<div class="filters" style="padding:0 0 12px"><div class="search wide">${icon('search')}<input id="allSrvQ" placeholder="Search by server, track or class…" value="${esc(S.allSrv.q || '')}" spellcheck="false"></div>
      <select class="input" data-server-filter="population" aria-label="Server population">${[['all', 'All servers'], ['populated', 'Not empty'], ['empty', 'Empty'], ['available', 'Hide full'], ['full', 'Full only']].map(([v, label]) => `<option value="${v}" ${filters.population === v ? 'selected' : ''}>${label}</option>`).join('')}</select><select class="input" data-server-filter="maxPing" aria-label="Maximum network ping">${[['', 'Any ping'], ['50', 'Under 50 ms'], ['100', 'Under 100 ms'], ['150', 'Under 150 ms'], ['250', 'Under 250 ms']].map(([v, label]) => `<option value="${v}" ${filters.maxPing === v ? 'selected' : ''}>${label}</option>`).join('')}</select><select class="input" data-server-filter="sort" aria-label="Server order"><option value="activity" ${filters.sort === 'activity' ? 'selected' : ''}>Activity</option><option value="ping" ${filters.sort === 'ping' ? 'selected' : ''}>Lowest ping</option></select><span class="count">${xs.length} shown</span>
      <button class="btn btn-icon" data-act="live-refresh" title="Reload">${icon('refresh')}</button></div>
    <p class="muted" style="font-size:12px">Only servers that currently have an CoreMX user on them are listed here.</p><div class="srv-list">${xs.map((s, i) => {
      const have = trackHave(s);
      const tl = trackLabel(s);
      const cap = Number(s.capacity || s.maxPlayers) || 0, pingTone = s.ping == null ? '' : s.ping < 80 ? 'good' : s.ping < 150 ? 'ok' : 'bad';
      return `<div class="srv live-srv" data-live-open="${all.indexOf(s)}" style="cursor:pointer"><div class="srv-pop ${s.riders.length ? 'busy' : ''}"><b>${s.riders.length}</b><small>${cap ? '/' + cap : 'riders'}</small></div>${pingTone ? `<span class="ping-dot ${pingTone}" title="${s.ping} ms"></span>` : ''}
        <div class="srv-txt"><div class="srv-heading"><div class="t">${esc(s.name)}</div>${s.private ? `<span class="live-private-label" title="Needs a password. Join it through MX Bikes: Multiplayer.">${icon('key')}Private</span>` : ''}${s.hosted ? `<span class="live-host-label" title="Hosted from MX Bikes rather than a dedicated server">Game hosted</span><span class="live-address-status" title="${s.addressObserved ? 'A rider who joined this World reported the game endpoint. Direct Join still depends on the host being reachable.' : 'This address is estimated from the host connection and game port. Direct Join may time out.'}">Address ${s.addressObserved ? 'observed' : 'estimated'}</span>` : ''}</div>
          <div class="m">${tl ? (have ? `<span style="color:var(--ok)">${icon('check')} ${esc(tl)}</span>` : `<span style="color:var(--warn)">${icon('alert')} ${esc(tl)} — not installed</span>`) : '<span class="muted">Track unknown</span>'}
          ${sessionLabel(s) ? ` · <b>${esc(sessionLabel(s))}</b>` : ''} · ${icon('user')} ${s.riders.length}${s.capacity || s.maxPlayers ? '/' + Number(s.capacity || s.maxPlayers) : ''} · ${s.ping == null ? 'Ping unknown' : `${s.ping} ms`}${s.categories.length ? ` · ${esc(s.categories.slice(0, 3).join(', '))}` : ''} · <span class="muted" data-live-seen="${i}">${esc(timeAgo(s.lastSeen))}</span></div></div>
        <div class="jactions">${tl && !have ? `<button class="btn btn-sm" data-live-find="${all.indexOf(s)}">${icon('search')}Get track</button>` : ''}
          ${s.private ? `<button class="btn btn-sm" data-live-join="${all.indexOf(s)}" title="Needs a password: join it through MX Bikes">${icon('key')}Join in MX Bikes</button>` : s.address ? `<button class="btn btn-sm btn-primary" data-live-join="${all.indexOf(s)}">${icon('play')}Join</button>` : `<button class="btn btn-sm" data-live-address="${all.indexOf(s)}" title="MX Bikes does not expose server IP addresses to plugins">${icon('settings')}Set address</button>`}</div></div>`;
    }).join('') || `<div class="set-card muted" style="text-align:center;padding:28px">No live servers yet. Servers appear here as soon as anyone using the app (with the plugin) rides on one.</div>`}</div>`;
  const qi = $('#allSrvQ');
  $$('[data-server-filter]', box).forEach((select) => select.addEventListener('change', () => { S.allSrv.filters[select.dataset.serverFilter] = select.value; drawLiveServers(); }));
  drawFriendsRiding();
  if (qi) qi.addEventListener('input', () => { S.allSrv.q = qi.value; clearTimeout(drawLiveServers.t); drawLiveServers.t = setTimeout(() => drawLiveServers().then(() => { const n = $('#allSrvQ'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }), 200); });
}

// Joining a live server: if other app users are riding there (their plugin reports it, or
// their Steam name is on the server's rider list), offer to download their free gear first
// so their bikes and outfits show up in game. Then the usual track check and join.
// Bikes the riders on a server use that you don't have (see bike-check.js). OEM bikes come from the
// official packs (OEM Packs downloads only the bikes you're missing); mod bikes are looked up in Get
// Mods. Resolves true to go on joining.
const PACK_NAMES = { mx: 'MX OEM', sm: 'Supermoto OEM', enduro: 'Enduro OEM', freeride: 'Freeride OEM' };
function installedBikeNames() {
  return (S.items || []).filter((i) => i.group === 'bikes' && !i.disabled).flatMap((i) => [i.name, i.title, i.info && i.info.name].filter(Boolean));
}
function missingBikesDialog(s, result) {
  return new Promise((resolve) => {
    const list = (bikes) => bikes.map((b) => `<li><b>${esc(b.bike)}</b> <span class="muted">· ${esc(b.category || 'class unknown')} · ${b.riders.length === 1 ? esc(b.riders[0]) : b.riders.length + ' riders'}</span></li>`).join('');
    const packRows = result.packs.map((p) => `<div class="set-card" style="margin:10px 0"><div style="display:flex;gap:12px;align-items:center"><div style="flex:1"><b>${esc(PACK_NAMES[p.pack] || 'OEM')} bikes you don't have</b><ul style="margin:6px 0 0 18px">${list(p.bikes)}</ul></div><button class="btn btn-primary" data-bike-pack="${esc(p.pack)}">${icon('download')}Get missing ${esc(PACK_NAMES[p.pack] || 'OEM')} bikes</button></div><p class="muted" style="margin:8px 0 0">Downloads only the bikes from the official pack that you're missing or that changed.</p></div>`).join('');
    const modRows = result.mods.length ? `<div class="set-card" style="margin:10px 0"><b>Mod bikes CoreMX couldn't find in your mods</b><ul style="margin:6px 0 0 18px">${result.mods.map((b, i) => `<li style="margin:4px 0"><b>${esc(b.bike)}</b> <span class="muted">· ${b.riders.length === 1 ? esc(b.riders[0]) : b.riders.length + ' riders'}</span> <button class="btn btn-sm" data-bike-find="${i}">${icon('search')}Find in Get Mods</button></li>`).join('')}</ul><p class="muted" style="margin:8px 0 0">A mod bike's name in game can differ from its folder, so you may already have it.</p></div>` : '';
    const m = modal({
      title: `Bikes on ${esc(s.name || 'this server')}`, size: 'md',
      body: `<div class="notice ${result.noneOwned ? 'warn' : 'info'}">${icon(result.noneOwned ? 'alert' : 'info')}<div>${result.noneOwned
        ? 'You don\'t seem to have any of the bikes riders use here. If this server needs one of them, MX Bikes will refuse to join with <b>Missing Bike</b>.'
        : 'Some riders here use bikes you don\'t have. You can still join on your own bike; MX Bikes may refuse with <b>Missing Bike</b> if the server needs one of these.'}</div></div>${packRows}${modRows}`,
      foot: '<span class="grow"></span><button class="btn" data-bike-cancel>Cancel</button><button class="btn btn-primary" data-bike-join>Join anyway</button>',
      onClose: () => resolve(false),
    });
    m.addEventListener('click', (e) => {
      const pack = e.target.closest('[data-bike-pack]'), find = e.target.closest('[data-bike-find]');
      if (pack) { m.close(); queueOpenLink({ type: 'oem', pack: pack.dataset.bikePack }); return; }
      if (find) {
        const b = result.mods[Number(find.dataset.bikeFind)];
        m.close();
        S.getSrc = 'free'; S.browse.tab = 'all'; S.browse.query = b.bike; S.browse.sort = 'relevance';
        S.browse.posts = []; S.browse.page = 0; S.browse.totalPages = 1; S.browse.req = (S.browse.req || 0) + 1;
        go('get');
        return;
      }
      if (e.target.closest('[data-bike-cancel]')) { m.close(); return; }
      if (e.target.closest('[data-bike-join]')) { resolve(true); m.close(); }
    });
  });
}

// ---------- Friends leaderboard ----------
// The 8 tracks you and your friends rode most recently, everyone's best lap per bike class (from
// MX Bikes' own records.ini; only mutual friends see each other). Challenge sets Play up for it.
const lapTime = (t) => { const m = Math.floor(t / 60), sec = t - m * 60; return `${m}:${sec.toFixed(3).padStart(6, '0')}`; };
const lapClassOf = (bike) => { const m = String(bike || '').match(/^(MX\w*?|SM\w*?|EN\w*?)OEM_/i); return m ? `${m[1].toUpperCase().replace(/^MXE$/, 'MX-E')} OEM` : 'Other bikes'; };
const lapKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
function leaderboardHtml(tracks) {
  if (!tracks.length) return `<div class="fr-empty"><div class="fr-empty-ico">${icon('clock')}</div><h3>No lap times yet</h3><p>Ride any track in MX Bikes. Your best laps, and your friends', show up here for the last 8 tracks you rode.</p></div>`;
  return tracks.map((t, ti) => `<div class="set-card lap-card"><div class="lap-head"><div><h3 style="margin:0">${esc(t.track)}</h3><span class="muted">${t.at ? 'Last lap ' + esc(timeAgo(t.at * 1000)) : ''}</span></div></div>
    ${t.classes.map((cl, ci) => `<div class="lap-class"><div class="lap-class-head"><b>${esc(cl.class)}</b><button class="btn btn-sm btn-primary" data-lap-challenge="${ti}|${ci}">${icon('play')}Challenge</button></div>
      <div class="lap-rows">${cl.entries.map((e, i) => `<div class="lap-row${e.me ? ' me' : ''}"><span class="lap-pos">${i + 1}</span><span class="lap-name">${esc(e.name || 'Rider')}${e.me ? ' <span class="muted">(you)</span>' : ''}</span><span class="lap-bike muted">${esc(prettyBikeId(e.bike))}</span><span class="lap-time mono">${lapTime(e.time)}</span><span class="lap-gap muted mono">${i ? '+' + (e.time - cl.entries[0].time).toFixed(3) : ''}</span></div>`).join('')}</div></div>`).join('')}</div>`).join('');
}
async function loadLeaderboard(c) {
  const box = $('#lapBoard', c); if (!box) return;
  if (!S.live.status?.service?.connected) { box.innerHTML = '<div class="set-card muted">Sign in with Steam to compare lap times with your friends.</div>'; return; }
  try { S.live.board = (await api.invoke('online:leaderboard')).tracks || []; }
  catch (e) { box.innerHTML = `<div class="notice warn">${icon('alert')}<div>${esc(cleanErr(e))}</div></div>`; return; }
  if (!box.isConnected) return;
  box.innerHTML = leaderboardHtml(S.live.board) + '<p class="muted" style="margin-top:10px">Best laps come from MX Bikes\' own records. Only friends who added you back can see yours; turn off "Share my riding status" in Sync settings to stop sharing them.</p>';
  box.querySelectorAll('[data-lap-challenge]').forEach((b) => b.addEventListener('click', () => {
    const [ti, ci] = b.dataset.lapChallenge.split('|').map(Number);
    lapChallenge(S.live.board[ti], S.live.board[ti].classes[ci]);
  }));
}
// Play with that track and a bike of that class: yours from the board, else the leader's, else any.
function lapChallenge(t, cl) {
  const track = (S.items || []).find((i) => i.group === 'tracks' && !i.disabled && [i.title, i.name, i.info && i.info.name].some((n) => n && lapKey(n) === lapKey(t.track)));
  if (!track) { toast(`You don't have <b>${esc(t.track)}</b> yet. Find it in Get Mods.`, 'info', 5000); findTrack(t.track); return; }
  const bikes = (S.items || []).filter((i) => i.group === 'bikes' && !i.disabled && lapClassOf(i.name) === cl.class);
  const has = (name) => bikes.find((b) => b.name.toLowerCase() === String(name || '').toLowerCase());
  const bike = has(cl.entries.find((e) => e.me)?.bike) || has(cl.entries[0]?.bike) || (cl.class !== 'Other bikes' ? bikes[0] : null);
  if (!bike && cl.class !== 'Other bikes') toast(`You have no ${esc(cl.class)} bike. Get the OEM pack in OEM Packs.`, 'info', 5000);
  if (bike) { S.rider.bike = bike.name; S.rider.selectionDirty = true; S.rider.bikes = null; }
  S.ride.track = track.name; S.gameTab = 'ride'; go('game');
  toast(`Set up: <b>${esc(track.title || track.name)}</b>${bike ? ' on <b>' + esc(bike.title || bike.name) + '</b>' : ''}. Beat ${esc(cl.entries[0]?.name || 'the best')}: ${cl.entries[0] ? lapTime(cl.entries[0].time) : ''}`, 'ok', 6000);
}

// A private server (needs a password): CoreMX can't give MX Bikes a password, so a join from here
// times out. Say so and point to the game's Multiplayer screen, where the password is asked for.
function privateServerDialog(s, tryAnyway) {
  const m = modal({
    title: `${icon('key')} ${esc(s.name)} is private`, size: 'sm',
    body: `<p style="margin-top:0">This server needs a password, so joining from CoreMX times out.</p>
      <p class="muted">Join it through MX Bikes instead: open <b>Multiplayer</b>, find <b>${esc(s.name)}</b> in the list and enter the password the host gave you.</p>`,
    foot: `${s.address ? '<button class="btn" data-pv-try>Try anyway</button>' : ''}<span class="grow"></span><button class="btn" data-close>Close</button><button class="btn btn-primary" data-pv-open>${icon('play')}Open MX Bikes</button>`,
  });
  $('[data-pv-open]', m).addEventListener('click', async () => {
    m.close();
    try {
      if (await api.invoke('game:running')) { toast('MX Bikes is already open: go to Multiplayer and find the server there.', 'info', 6000); return; }
      if (await confirmRiderBeforeGame('launch') === 'cancel') return;
      await api.invoke('game:launch');
      toast(`Opening MX Bikes. Go to <b>Multiplayer</b> and join <b>${esc(s.name)}</b> with its password.`, 'info', 8000);
    } catch (e) { toast(esc(cleanErr(e)), 'err', 5000); }
  });
  const t = $('[data-pv-try]', m); if (t) t.addEventListener('click', () => { m.close(); tryAnyway(); });
}

async function joinLiveServer(s, { privateOk = false } = {}) {
  if (s.private && !privateOk) return privateServerDialog(s, () => joinLiveServer(s, { privateOk: true }));
  if (typeof bikeCheck !== 'undefined' && (s.riders || []).length) {
    const result = bikeCheck.check(s.riders, installedBikeNames());
    if (result.missing.length && !(await missingBikesDialog(s, result))) return;
  }
  const join = async () => {
    // The list can sit open while a host's estimated endpoint is replaced by the address
    // observed by a rider who joined in-game. Use the current endpoint, not the card's copy.
    try {
      const latest = await api.invoke('online:servers');
      // The same row (servers can share a name): by its id, else by name.
      const current = (latest.servers || []).find((row) => s.id && row.id ? row.id === s.id : row.name?.toLowerCase() === s.name?.toLowerCase());
      if (!current || (s.trackId && current.trackId && s.trackId.toLowerCase() !== current.trackId.toLowerCase())) {
        toast('This server changed or went offline. Refresh the list before joining.', 'info', 6000);
        return;
      }
      s = current;
    } catch { toast('Could not refresh this server address; trying the last known one.', 'info', 5000); }
    if (!s.address) { toast('This server does not have a join address yet.', 'info', 5000); return; }
    // Home-hosted (Host World) servers are often only reachable through the in-game browser.
    if (s.hosted) toast(`<b>${esc(s.name)}</b> is game hosted. If MX Bikes says <b>connection timed out</b>, join it from <b>Multiplayer → World</b> in the game.`, 'info', 9000);
    return joinServer(s.address, { name: s.name, address: s.address, track: trackLabel(s), trackId: s.trackId || '' });
  };
  const st = S.live.status;
  if (!st || !st.service.connected || !s.name) return join();
  toast('Checking riders on this server…', 'info', 2500);
  let riders;
  try {
    riders = await Promise.race([api.invoke('online:serverRiders', s.name, { id: s.id, address: s.address }), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 12000))]);
  } catch (e) {
    if (!/timeout/.test(e.message || '')) toast(esc(cleanErr(e)), 'info', 5000);
    return join();
  }
  // Their files: each comes from the MXB Mods download it was installed from (v30; nothing is
  // uploaded). Older states can't occur any more but are still counted, harmlessly.
  const UPLOADING = ['waiting', 'uploading'];
  const count = (r, states) => r.items.filter((it) => states.includes(it.state)).length;
  const sizeOf = (r) => r.items.filter((it) => it.state === 'ready').reduce((n, it) => n + (it.size || 0), 0);
  // Missing paints, or models (helmet, boots, rider model, protector) CoreMX can look up on MXB Mods.
  const modelsMissing = (r) => (r.unavailable || []).filter((u) => u.state === 'unavailable' && u.included !== 'bike' && !GEAR_UNFETCHABLE.test(u.error || '')).length;
  const want = riders.filter((r) => count(r, ['ready', ...UPLOADING, 'offline', 'waitsfor']) || modelsMissing(r));
  if (!want.length) {
    if (riders.length) toast(`You already have the gear for ${riders.length === 1 ? esc(riders[0].name) : riders.length + ' riders'} on this server`, 'ok', 2500);
    return join();
  }
  const fmt = (n) => (typeof fmtSize === 'function' ? fmtSize(n) : `${Math.round(n / 1024)} KB`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const row = (r, i) => {
    const ready = count(r, ['ready', 'waitsfor']), uploading = count(r, UPLOADING), offline = count(r, ['offline']), models = modelsMissing(r);
    const paid = (r.unavailable || []).filter((u) => /paid|store-protected/i.test(u.error || '')).length;
    const needs = [...new Map(r.items.flatMap((it) => it.needs || []).map((n) => [`${n.kind}|${n.name}`, n])).values()];
    const parts = [ready ? `${plural(ready, 'paint')}${sizeOf(r) ? ` · ${fmt(sizeOf(r))}` : ''}` : '', models ? plural(models, 'model') + ' (helmet, boots…)' : '', uploading ? `${plural(uploading, 'file')} uploading from their CoreMX` : '', offline ? `${plural(offline, 'file')} when their CoreMX is online` : ''].filter(Boolean);
    return `<label class="sr-row"><input type="checkbox" data-sr="${i}" ${ready || uploading || models ? 'checked' : ''}><span class="fr-av">${esc((r.name || '?').slice(0, 1).toUpperCase())}</span>
      <span class="sr-txt"><b>${esc(r.name)}</b><small>${parts.join(' · ')}${r.bikeName || r.bike ? ` · ${esc(prettyBikeId(r.bikeName || r.bike))}` : ''}</small>
      ${needs.filter((n) => !needInstalling(n, [...r.items, ...(r.unavailable || [])])).length ? `<small class="sr-warn">Needs ${needs.filter((n) => !needInstalling(n, [...r.items, ...(r.unavailable || [])])).map((n) => esc(n.name.replace(/_/g, ' '))).join(', ')} to show fully</small>` : ''}${needs.some((n) => needInstalling(n, [...r.items, ...(r.unavailable || [])])) ? `<small class="muted">Installing ${needs.filter((n) => needInstalling(n, [...r.items, ...(r.unavailable || [])])).map((n) => esc(n.name.replace(/_/g, ' '))).join(', ')}…</small>` : ''}${paid ? `<small class="muted">${paid} paid item${paid > 1 ? 's' : ''} not shared</small>` : ''}</span>
      <span class="sr-via" title="${r.via === 'name' ? 'Their Steam name matches a rider on this server' : 'Their game plugin reports this server'}">${r.via === 'name' ? 'Name match' : 'On server'}</span></label>`;
  };
  // Closing the window any way (X, clicking outside, Skip) stops the wait; it never joins later by itself.
  let joinNow = false;
  const m = modal({
    title: `Riders on ${esc(s.name)}`, size: 'sm', onClose: () => { joinNow = true; },
    body: `<p class="muted" style="margin-top:0">${want.length === 1 ? 'A rider' : `${want.length} riders`} on this server use${want.length === 1 ? 's' : ''} CoreMX. Download their gear so you see their bikes and outfits in game? CoreMX installs each item from the MXB Mods download it came from, and checks it is the exact same file. Your own outfit stays as it is.</p><div class="sr-list">${want.map(row).join('')}</div><div class="sr-progress muted" hidden></div>`,
    foot: `<button class="btn" data-sr-skip>Join without gear</button><span class="grow"></span><button class="btn btn-primary" data-sr-go>${icon('download')}Download & join</button>`,
  });
  $('[data-sr-skip]', m).addEventListener('click', () => {
    const waiting = m.dataset.waiting === '1';
    joinNow = true; m.close(); join();
    if (waiting) toast('Joining now. The rest of the gear keeps installing in the background; the CoreMX overlay in game shows what is still coming.', 'info', 7000);
  });
  $('[data-sr-go]', m).addEventListener('click', async (e) => {
    const ids = $$('[data-sr]', m).filter((c) => c.checked).map((c) => want[Number(c.dataset.sr)].id);
    if (!ids.length) { m.close(); return join(); }
    const goBtn = e.target.closest('[data-sr-go]'); goBtn.disabled = true; goBtn.innerHTML = '<div class="spinner"></div>Waiting for gear…';
    // The other button joins right away; the gear keeps installing in the background.
    const skip = $('[data-sr-skip]', m);
    skip.textContent = 'Skip, join now'; skip.title = 'Join now. The gear keeps installing in the background.';
    m.dataset.waiting = '1';
    $('.modal-head h3', m).textContent = 'Getting gear before you join';
    $('.modal-body > p', m).textContent = 'CoreMX joins by itself once every item is installed (paints, helmets, boots, rider models and protectors), so their bikes and outfits are there when you load in.';
    const p = $('.sr-progress', m); p.hidden = false; p.innerHTML = '<div class="spinner"></div> Checking gear…';
    const sync = () => api.invoke('online:syncServerRiders', s.name, ids, { id: s.id, address: s.address });
    let results;
    try { results = await sync(); }
    catch (err) { if (!joinNow) { toast(esc(cleanErr(err)), 'err', 6000); m.close(); join(); } return; }
    if (joinNow) return;
    if (!gearWaitRows(results).some((r) => r.track || r.waits)) {
      toast('Nothing to install from MXB Mods', 'ok', 4000);
      m.close(); return join();
    }
    const rows = await runGearWait({
      list: $('.sr-list', m), progress: p, results, sync, stopped: () => joinNow, skipLabel: 'Skip, join now', doneText: 'All set. Joining…',
      onDownloads: () => { joinNow = true; m.close(); go('downloads'); toast('Make the choice there, then join the server again.', 'info', 6000); },
    });
    if (!rows || joinNow) return;
    const failed = rows.filter((r) => r.cls === 'err').length;
    if (failed) toast(`${plural(failed, 'item')} couldn't be installed. The overlay and Missing gear say which.`, 'info', 6000);
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (joinNow) return;
    m.close(); join();
  });
}

// ---------- Waiting for gear (the join window and the gear restore) ----------
// One row per item that isn't installed: paints and liveries (items), and models (helmet, boots,
// rider model, protector: unavailable entries CoreMX looks up on MXB Mods). track: read again every
// second (friendGear:statuses). waits: a paint waiting for its model; once the model is in, the next
// sync installs it. key keeps a row's start time across syncs. results: paintsync reports.
const plural2 = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const GEAR_UNFETCHABLE = /paid|store-protected|tied to your account|account-bound/i;
// bikeWaits: a livery waits for its bike (the restore gets the bike too); in the join window it doesn't.
function gearWaitRows(results, prev = [], { bikeWaits = false } = {}) {
  const old = new Map((prev || []).map((r) => [r.key, r]));
  const rows = [];
  const add = (row) => rows.push({ ...row, since: old.get(row.key)?.since || Date.now() });
  for (const r of results || []) {
    const cur = Object.fromEntries((r.equipped || []).map((e) => [e.slot, e.value]));
    const entries = [...(r.items || []), ...(r.unavailable || [])];
    for (const u of r.unavailable || []) {
      if (u.state === 'have') continue;
      const name = cur[u.slot] || '';
      const base = { key: `${r.id}|${u.slot}|${name}`, rider: r.name || '', slot: u.slot, name, label: String(name).replace(/_/g, ' ') || u.label || u.slot, model: true };
      if (u.included === 'bike') { add({ ...base, label: u.label || base.label, text: `Comes with the bike (${prettyBikeId(r.bikeName || r.bike || '')})`, cls: 'warn', bikeItem: true }); continue; }
      if (GEAR_UNFETCHABLE.test(u.error || '')) { add({ ...base, text: 'Paid or tied to their account, so it is not shared', cls: '' }); continue; }
      if (!name) continue;
      const row = { ...base, track: true };
      add({ ...row, ...judgeJoinGear({ ...row, since: old.get(row.key)?.since || Date.now() }, u.find || null, Date.now()) });
    }
    for (const it of r.items || []) {
      const name = it.value || cur[it.slot] || '';
      const base = { key: `${r.id}|${it.slot}|${name}`, rider: r.name || '', slot: it.slot, name, label: it.label || String(name).replace(/_/g, ' ') || it.slot };
      const info = (text, cls = 'warn') => add({ ...base, text, cls });
      const since = old.get(base.key)?.since || Date.now();
      switch (it.state) {
        case 'page': add({ ...base, track: true, ...judgeJoinGear({ ...base, since }, it.page, Date.now()) }); break;
        case 'linkfailed': add({ ...base, track: true, firstError: it.error || '', ...judgeJoinGear({ ...base, since, firstError: it.error || '' }, null, Date.now()) }); break;
        case 'downloaded': info('Downloaded', 'ok'); break;
        case 'outdated': info('Their file differs from what its MXB Mods download gives now, so it is not installed'); break;
        case 'nolink': info('Not on MXB Mods as their exact file'); break;
        case 'waitsfor': {
          const needs = it.needs || [];
          const names = needs.map((n) => String(n.name).replace(/_/g, ' ')).join(', ') || 'another mod';
          if (needs.length && needs.every((n) => n.kind === 'bike' ? bikeWaits : needInstalling(n, entries))) add({ ...base, waits: true, pending: true, text: `Waits for ${names} to install` });
          else info(`Needs ${names} first`);
          break;
        }
        case 'offline': info('Comes when their CoreMX is open'); break;
        case 'failed': case 'stalled': info(it.error ? `Couldn't get it: ${it.error}` : "Couldn't get it", 'err'); break;
        default: break;
      }
    }
  }
  return rows;
}
// Shows the rows in list and progress until nothing is pending or needs you; returns the final rows,
// or null when stopped() (the window closed or the player skipped). sync() fetches the reports again
// (while a paint waits for its model); extraRows() adds rows of the caller's own (the restore's bike).
async function runGearWait({ list, progress, results, sync, stopped, extraRows = () => [], onDownloads = () => {}, skipLabel = 'Skip', doneText = 'All set.', bikeWaits = false, wantSync = () => false }) {
  let rows = gearWaitRows(results, [], { bikeWaits }), all = rows, sig = '', lastSync = Date.now();
  const draw = () => {
    const s2 = JSON.stringify(all.map((r) => [r.key, r.text, r.cls, r.need, r.pct, r.pending]));
    if (s2 === sig) return; sig = s2;
    list.innerHTML = all.map((r, i) => `<div class="sr-row jg-row${r.cls ? ' jg-' + r.cls : ''}"><span class="jg-ico">${r.pending ? '<div class="spinner"></div>' : icon(r.cls === 'ok' ? 'check' : r.cls === 'err' ? 'x' : 'info')}</span>
      <span class="sr-txt"><b>${esc(r.label)}</b><small>${r.rider ? esc(r.rider) + ' · ' : ''}${esc(r.text)}</small>${r.pct != null ? `<span class="jg-bar"><i style="width:${r.pct}%"></i></span>` : ''}</span>
      ${r.button || (r.need === 'browser' ? `<button class="btn btn-sm btn-primary" data-jg-browser="${i}">${icon('external')}Open in browser</button>` : r.need === 'review' ? `<button class="btn btn-sm" data-jg-downloads>${icon('download')}Open Downloads</button>` : '')}</div>`).join('');
    const pending = all.filter((r) => r.pending).length, needYou = all.filter((r) => r.need).length;
    progress.innerHTML = pending ? `<div class="spinner"></div> Installing ${plural2(pending, 'item')}…${needYou ? ` · ${needYou} need${needYou === 1 ? 's' : ''} you` : ''}` : needYou ? `${plural2(needYou, 'item')} need${needYou === 1 ? 's' : ''} you. Do that, or click <b>${esc(skipLabel)}</b>.` : esc(doneText);
  };
  list.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-jg-browser]');
    if (b) {
      const r = all[Number(b.dataset.jgBrowser)]; b.disabled = true;
      api.invoke('friendGear:browser', r.slot, r.name)
        .then((ok) => { if (ok) toast('A browser window opened: click the download button there. It installs by itself.', 'info', 6000); else toast('CoreMX lost track of this download. Try again in a moment.', 'err', 6000); })
        .catch((err) => toast(esc(cleanErr(err)), 'err', 6000));
      return;
    }
    if (ev.target.closest('[data-jg-downloads]')) onDownloads();
  });
  while (!stopped()) {
    // A paint waiting for its model: once the model is in, a new sync installs the paint.
    if (Date.now() - lastSync > 5000 && (rows.some((r) => r.waits) || wantSync())) {
      try { const fresh = await sync(); if (stopped()) return null; rows = gearWaitRows(fresh, rows, { bikeWaits }); } catch {}
      lastSync = Date.now();
    }
    const tracked = rows.filter((r) => r.track);
    let sts = [];
    if (tracked.length) { try { sts = await api.invoke('friendGear:statuses', tracked.map((r) => ({ slot: r.slot, name: r.name }))); } catch {} }
    if (stopped()) return null;
    tracked.forEach((r, i) => Object.assign(r, judgeJoinGear(r, sts[i], Date.now())));
    let extra = [];
    try { extra = await extraRows(); } catch {}
    if (stopped()) return null;
    all = [...extra, ...rows];
    draw();
    if (!all.some((r) => r.pending || r.need)) return all;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return null;
}
// One tracked item's row from its friend-gear status (null: no fetch yet). Searching for over a minute
// counts as failed. need: 'browser' (an Open in browser button) or 'review' (a choice in Downloads).
function judgeJoinGear(row, st, now) {
  const out = { pending: false, need: null, pct: null, cls: '', text: '' };
  const browserOnly = (err) => /browser/i.test(err || '');
  if (!st || st.state === 'searching') {
    if (!st && browserOnly(row.firstError)) return { ...out, need: 'browser', cls: 'warn', text: 'Only downloads in your browser' };
    if (!st && row.firstError) return { ...out, cls: 'err', text: `Couldn't install: ${row.firstError}` };
    if (now - (row.since || now) > 60 * 1000) return { ...out, cls: 'err', text: "Couldn't find its download" };
    return { ...out, pending: true, text: 'Finding its download…' };
  }
  if (st.state === 'installed') return { ...out, cls: 'ok', text: 'Installed' };
  if (st.state === 'failed' || st.state === 'nomatch') {
    if (browserOnly(st.error)) return { ...out, need: 'browser', cls: 'warn', text: 'Only downloads in your browser' };
    return { ...out, cls: 'err', text: st.error ? `Couldn't install: ${st.error}` : "Couldn't install" };
  }
  switch (st.jobState) {
    case 'queued': return { ...out, pending: true, text: 'Queued' };
    case 'downloading': {
      const pct = st.progress == null ? null : Math.round(st.progress * 100);
      return { ...out, pending: true, pct, text: pct == null ? 'Downloading…' : `Downloading ${pct}%` };
    }
    case 'browser': return { ...out, need: 'browser-open', cls: 'warn', text: 'Click the download button in the browser window' };
    case 'review': return { ...out, need: 'review', cls: 'warn', text: 'Needs a choice in Downloads' };
    case 'extracting': return { ...out, pending: true, text: 'Unpacking…' };
    default: return { ...out, pending: true, text: 'Installing…' };
  }
}

function openLiveServer(s) {
  const tl = trackLabel(s), have = trackHave(s);
  let showAllRiders = false;
  const ridersBody = () => {
    const riders = [...(s.riders || [])].sort((a, b) => !!b.coremxName - !!a.coremxName), shown = showAllRiders ? riders : riders.slice(0, 5);
    const onCoreMx = riders.filter((r) => r.coremxName).length;
    return `<div class="muted" style="margin-bottom:12px">${tl ? `Track: <b style="color:var(--text)">${esc(tl)}</b> ${have ? `<span style="color:var(--ok)">${icon('check')} installed</span>` : `<span style="color:var(--warn)">not installed</span>`}` : 'Track unknown'}
        ${sessionLabel(s) ? ` · ${esc(sessionLabel(s))}` : ''} · seen ${esc(timeAgo(s.lastSeen))}${s.address ? ` · <span class="mono">${esc(s.address)}</span>` : ''}</div>
      <div class="section-title" style="margin-top:0">Riders (${riders.length})${onCoreMx ? ` · ${onCoreMx} use CoreMX` : ''}</div>
        <div class="srv-list">${shown.map((r) => `<div class="srv"><div class="srv-ico" style="border-radius:50%">${esc((r.coremxName || r.name || '?').slice(0, 1).toUpperCase())}</div><div class="srv-txt"><div class="t">${esc(r.coremxName || r.name)}${r.coremxName ? ' <span class="coremx-badge" title="Uses CoreMX">CoreMX</span>' : ''}</div><div class="m">${r.coremxName && r.coremxName !== r.name ? `MX Bikes: ${esc(r.name)} · ` : ''}${esc(r.bike)}${r.category ? ` · ${esc(r.category)}` : ''}</div></div></div>`).join('') || '<div class="srv muted">No rider list yet.</div>'}</div>
      ${riders.length > 5 ? `<button class="btn" style="margin-top:12px" data-live-riders-toggle>${showAllRiders ? 'Show fewer riders' : `Show all ${riders.length} riders`}</button>` : ''}`;
  };
  const m = modal({
    title: esc(s.name),
    body: ridersBody(),
    foot: `${tl && !have ? `<button class="btn" data-live-mfind>${icon('search')}Get track</button>` : ''}<span class="grow"></span>${s.address || s.private ? '' : `<button class="btn" data-live-maddress>${icon('settings')}Set address</button>`}<button class="btn" data-close>Close</button>
      ${s.private ? `<button class="btn btn-primary" data-live-mjoin>${icon('key')}Join in MX Bikes</button>` : s.address ? `<button class="btn btn-primary" data-live-mjoin>${icon('play')}Join</button>` : ''}`,
  });
  m.addEventListener('click', (e) => { if (e.target.closest('[data-live-riders-toggle]')) { showAllRiders = !showAllRiders; $('.modal-body', m).innerHTML = ridersBody(); } });
  const f = $('[data-live-mfind]', m); if (f) f.addEventListener('click', () => { m.close(); findTrack(tl); });
  const j = $('[data-live-mjoin]', m); if (j) j.addEventListener('click', () => { m.close(); joinLiveServer(s); });
  const address = $('[data-live-maddress]', m); if (address) address.addEventListener('click', () => { m.close(); setLiveServerAddress(s); });
}

// MX Bikes plugins deliberately receive server names but not their network
// addresses. Let a player associate an address once; it is saved locally and
// immediately makes that live listing (and future matching listings) joinable.
async function setLiveServerAddress(server) {
  const m = modal({
    title: `Set address — ${esc(server.name)}`,
    size: 'sm',
    body: `<p class="muted">MX Bikes does not give plugins a server IP address. Enter the address you use in the game browser for this server.</p><label class="field"><span>Server address</span><input id="liveServerAddress" class="input mono" placeholder="123.45.67.89:54210" style="width:100%" autocomplete="off" spellcheck="false"></label>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-live-address-save>Save address</button>',
  });
  const input = $('#liveServerAddress', m);
  const save = $('[data-live-address-save]', m);
  save.addEventListener('click', async () => {
    const address = input.value.trim();
    if (!/^[a-z0-9.-]+:\d{2,5}$/i.test(address)) { toast('Address should look like 123.45.67.89:54210', 'err'); input.focus(); return; }
    save.disabled = true;
    try {
      if (!S.servers) S.servers = await api.invoke('servers:list');
      const saved = { name: server.name, address, track: trackLabel(server), addedAt: Date.now() };
      const at = S.servers.findIndex((row) => String(row.name || '').trim().toLowerCase() === String(server.name || '').trim().toLowerCase());
      if (at >= 0) S.servers[at] = { ...S.servers[at], ...saved };
      else S.servers.push(saved);
      S.servers = await api.invoke('servers:save', S.servers);
      server.address = address;
      for (const row of S.live.servers?.servers || []) if (row.name === server.name && !row.address) row.address = address;
      m.close(); await drawLiveServers();
      toast(`Saved the address for <b>${esc(server.name)}</b>`, 'ok');
    } catch (error) { save.disabled = false; toast(esc(cleanErr(error)), 'err', 6000); }
  });
  setTimeout(() => input.focus(), 30);
}

// ---------- Friends ----------
// Layout: a slim online line, then your friends (status, join, their synced paints), then a small
// "Sharing" card. Adding friends happens in one popup (Steam friends, or a friend code).
// A model a synced paint waits for (n: { kind, name }) that is being installed right now: by friend
// sync for the same rider (entries: their items and unavailable gear), or any running download
// whose title names it. Then the row says "installing", not "needs".
const NEED_SLOT = { helmet: 'helmet', boots: 'boots', protection: 'protection', bike: 'bike' };
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function needInstalling(n, entries = []) {
  const slot = NEED_SLOT[n.kind];
  if (slot && entries.some((e) => e && e.slot === slot && (e.state === 'page' || ['searching', 'installing'].includes(e.find && e.find.state)))) return true;
  const want = squash(n.name);
  if (want.length < 4 || typeof S === 'undefined' || !S.jobs) return false;
  return [...S.jobs.values()].some((j) => ['queued', 'downloading', 'extracting', 'installing'].includes(j.status) && (squash(j.title).includes(want) || want.includes(squash(j.title)) && squash(j.title).length >= 6));
}
const needKind = (n) => ({ bike: 'bike', helmet: 'helmet', boots: 'boots', protection: 'protector' }[n.kind] || n.kind);
function needLabel(n, entries) {
  return needInstalling(n, entries) ? `Installing ${needKind(n)} ${n.name.replace(/_/g, ' ')}… it shows once that finishes` : '';
}

function friendGearSummary(items) {
  const files = items || [];
  const got = files.filter((it) => it.state === 'downloaded' || it.state === 'have').length;
  const queued = files.filter((it) => it.state === 'ready' || it.state === 'page').length;
  // v30: gear comes only from its MXB Mods download. Without one (or an older version) it can't come.
  const noLink = files.filter((it) => it.state === 'nolink' || it.state === 'outdated').length;
  const waits = files.filter((it) => it.state === 'waitsfor').length;
  const attention = files.filter((it) => ['failed', 'linkfailed', 'name-taken', 'skipped'].includes(it.state)).length;
  const count = `${got} of ${files.length} files synced`;
  return { got, queued, attention: attention + noLink, complete: got === files.length,
    text: queued ? `${queued} installing from MXB Mods · ${count}`
      : waits ? `${waits} waiting for a bike or model you don't have yet · ${count}`
      : noLink ? `${noLink} file${noLink === 1 ? '' : 's'} they need to reinstall through CoreMX · ${count}`
      : attention ? `${attention} file${attention === 1 ? '' : 's'} need attention · ${count}` : count };
}
async function renderFriends(c) {
  if (!c) return;
  if (c.id === 'content' && S.view !== 'friends') { if (S.friendsPanel?.body) await renderFriends(S.friendsPanel.body); if (S.view === 'online' && S.onlineTab === 'friends') return renderSync(c); return; }
  if (!S.friends) S.friends = await api.invoke('friends:list');
  if (!S.accounts.steam) await refreshAccounts();
  const st = await liveStatus();
  // The page may have changed while waiting; don't draw Friends over another page.
  if (c.id === 'content' && S.view !== 'friends') return;
  if (c.isConnected === false) return;
  const connected = !!(st && st.service.connected);
  if (connected && Date.now() >= (S.live.friendsNext || 0) && !S.live.friendsRequest) {
    S.live.friendsLoading = true;
    refreshLiveList('friends')
      .finally(() => {
        S.live.friendsLoading = false;
        if (S.friendsPanel?.body) renderFriends(S.friendsPanel.body);
        if (S.view === 'friends') renderFriends($('#content'));
      });
  }
  const live = new Map((S.live.friends || []).map((f) => [f.id, f]));
  const paints = new Map(((st && st.paintSync && st.paintSync.friends) || []).map((f) => [f.id, f]));

  // One status per friend: [dot colour, text, sort weight]
  const statusOf = (f) => {
    if (!connected) return ['off', 'Offline — go online to see status', 3];
    const l = live.get(f.code);
    if (!l) return ['off', S.live.friendsLoading ? 'Checking…' : '—', 3];
    if (l.status === 'not-on-service') return ['off', "Hasn't installed CoreMX yet", 4];
    if (l.status === 'not-added-back') return ['wait', 'Waiting for them to add you back', 2];
    if (l.status === 'hidden' || !l.online) return ['off', l.lastSeen ? `Offline · last seen ${timeAgo(l.lastSeen)}` : 'Offline', 3];
    if (l.server) return ['ride', `Riding on ${l.server}${l.trackName || l.trackId ? ` · ${l.trackName || l.trackId}` : ''}${sessionLabel(l) ? ` · ${sessionLabel(l)}` : ''}`, 0];
    if (l.inEvent) return ['ride', `In a riding session${l.trackName ? ` · ${l.trackName}` : ''}`, 0];
    return ['on', l.inGame ? 'In MX Bikes' : 'Online in the manager', 1];
  };
  const joinable = (f) => { const l = live.get(f.code); return l && l.status === 'ok' && l.online && l.server && l.address ? l : null; };
  const paintLine = (f) => {
    const p = paints.get(f.code);
    if (!p || (!p.items.length && !(p.unavailable || []).length)) return '';
    const summary = friendGearSummary(p.items);
    const need = [...new Map(p.items.flatMap((it) => it.needs).map((n) => [`${n.kind}|${n.name}`, n])).values()];
    const bike = prettyBikeId(p.bikeName || p.bike || '');
    const protectedItems = (p.unavailable || []).filter((it) => /paid|store-protected/i.test(it.error || ''));
    return `<div class="fr-loadout">${bike ? `<div class="fr-bike">${icon('bike')}<span>${esc(bike)}</span></div>` : ''}${p.items.length ? `<div class="fr-sync-state ${summary.queued || summary.attention ? 'pending' : summary.complete ? 'complete' : ''}">${icon(summary.complete && !summary.queued && !summary.attention ? 'check' : 'refresh')}<span>${esc(summary.text)}</span></div>` : ''}
      ${paidModsSummary(protectedItems)}
      ${need.map((n) => needLabel(n, [...p.items, ...(p.unavailable || [])]) ? `<span class="fr-need installing">${icon('refresh')}${esc(needLabel(n, [...p.items, ...(p.unavailable || [])]))}</span>` : `<button class="fr-need" data-act="paint-get" data-name="${esc(n.name)}" title="Search Get Mods for it">Needs ${esc({ bike: 'bike', helmet: 'helmet', boots: 'boots', protection: 'protector' }[n.kind] || n.kind)} ${esc(n.name.replace(/_/g, ' '))} ${icon('search')}</button>`).join('')}</div>`;
  };

  const query = (S.live.friendQuery || '').trim().toLowerCase();
  const rows = S.friends.map((f, i) => ({ f, i, s: statusOf(f) })).filter(({ f, s }) => !query || `${f.name} ${f.code} ${s[1]}`.toLowerCase().includes(query)).sort((a, b) => a.s[2] - b.s[2] || a.f.name.localeCompare(b.f.name));
  const pageSize = c.id === 'content' ? 12 : 5;
  const visible = S.live.showAllFriends ? rows : rows.slice(0, pageSize);
  const friendCard = ({ f, i, s }) => {
    const j = joinable(f);
    return `<div class="fr-row" data-friend-open="${i}"><button class="fr-av fr-open" data-friend-details="${i}" aria-label="View ${esc(f.name)}'s gear">${friendFace(withPhoto(f))}<span class="fr-dot ${s[0]}"></span></button>
    <div class="fr-txt"><div class="fr-name">${esc(f.name)}</div><div class="fr-status ${s[0]}" data-friend-status="${i}">${esc(s[1])}</div>${paintLine(f)}</div>
      <div class="fr-act"><button class="btn btn-sm" data-friend-details="${i}">${icon('shirt')}Gear & sync</button>${j ? `<button class="btn btn-sm btn-primary" data-friend-join="${i}">${icon('play')}Join</button>` : ''}
        <button class="btn btn-sm btn-ghost btn-icon fr-remove" data-friend-remove="${i}" title="Remove ${esc(f.name)} from friends" aria-label="Remove friend ${esc(f.name)}">${icon('trash')}</button></div></div>`;
  };

  const ps = st && st.paintSync;
  const steam = S.accounts.steam || {};
  const banner = !st ? '' : setupAlertHtml(st) && (!connected || st.service.verified === false || st.service.signingIn) ? '' : !connected && (st.service.needsSignIn || st.service.signingIn)
    ? `<div class="fr-banner off"><span class="fr-dot off"></span><div>${st.service.signingIn ? (st.service.signingIn.confirmed ? '<b>Steam confirmed your account.</b> If your browser asks, allow it to open CoreMX.' : "<b>Waiting for Steam…</b> Sign in on Steam's page in your browser.") : '<b>Sign in with Steam</b> to see friends, live servers and share gear. Steam\'s own page opens in your browser.'}</div>${st.service.signingIn ? '<button class="btn btn-sm" data-act="live-signin-cancel">Cancel</button>' : `<button class="btn btn-sm btn-primary" data-act="live-signin">${icon('steam')}Sign in with Steam</button>`}</div>`
    : !connected
    ? `<div class="fr-banner off"><span class="fr-dot off"></span><div><b>You're offline.</b> ${st.service.defaultUrl ? "Friends' status and paint sync are paused until the online service is reachable." : 'Online features are not set up in this copy of the app.'}</div>${st.service.defaultUrl ? `<button class="btn btn-sm" data-act="live-connect">Try again</button>` : ''}</div>`
    : st.service.verified === false && !st.service.signingIn
    ? `<div class="fr-banner tip">${icon('steam')}<div>Online as <b>${esc(st.service.name || steam.name || '')}</b>. <b>Verify with Steam</b> to turn online features back on: friends, live servers, gear sharing and the leaderboard. Friends and settings stay.</div><button class="btn btn-sm btn-primary" data-act="live-signin">${icon('steam')}Verify with Steam</button></div>`
    : st.service.signingIn
    ? `<div class="fr-banner tip">${icon('steam')}<div>${st.service.signingIn.confirmed ? '<b>Steam confirmed your account.</b> If your browser asks, allow it to open CoreMX.' : "<b>Waiting for Steam…</b> Sign in on Steam's page in your browser."}</div><button class="btn btn-sm" data-act="live-signin-cancel">Cancel</button></div>`
    : `<div class="fr-banner on"><span class="fr-dot ride"></span><div>Online as <b>${esc(st.service.name || steam.name || '')}</b>${st.service.error ? ` · <span style="color:var(--warn)">${esc(st.service.error)}</span>` : ''}</div>
        ${ps && ps.enabled ? `<span class="muted" style="font-size:12px">${ps.busy ? 'Syncing paints…' : ps.at ? `Paints synced ${esc(timeAgo(ps.at))}` : ''}</span>` : ''}</div>`;
  const alert = setupAlertHtml(st);
  const pluginTip = alert ? '' : st && st.plugin.available && (!st.plugin.installed || st.plugin.needsUpdate)
    ? `<div class="fr-banner tip">${icon('info')}<div>${st.plugin.needsUpdate ? 'Close MX Bikes and update the game plugin to report server sessions.' : 'Install the game plugin so friends can see which server you\'re on.'}</div><button class="btn btn-sm" data-act="live-plugin-install">${st.plugin.needsUpdate ? 'Update plugin' : 'Install'}</button></div>` : '';
  const featuresTip = st?.plugin?.installed ? pluginFeaturesHtml(S.pluginFeatures, true) : '';
  const missing = connected ? (ps?.needsYou || []).length : 0;
  const missingTip = (missing ? `<div class="fr-banner tip">${icon('alert')}<div><b>${missing} item${missing === 1 ? '' : 's'} of other riders' gear</b> CoreMX couldn't find by itself.</div><button class="btn btn-sm btn-primary" data-missing-open-all>Missing gear</button></div>` : '') + (connected ? unlinkedTipHtml(ps) : '');
  if (connected && c.id === 'content') noteUnlinked(ps);

  // Your own card: who you are and what your friends are up to.
  const counts = { ride: rows.filter((r) => r.s[0] === 'ride').length, on: rows.filter((r) => r.s[0] === 'on').length };
  const meCard = c.id === 'content' ? `<div class="me-card"><div class="me-av">${steam.avatarData ? `<img src="${esc(steam.avatarData)}" alt="">` : icon('steam')}<span class="fr-dot ${connected ? 'ride' : 'off'}"></span></div>
    <div class="me-name">${esc(steam.name || st?.service?.name || 'You')}</div><div class="me-sub">${connected ? 'Online' : 'Offline'}</div>
    <div class="me-stats"><div><b>${S.friends.length}</b><small>Friends</small></div><div><b>${counts.ride}</b><small>Riding</small></div><div><b>${counts.on}</b><small>Online</small></div></div>
    <button class="btn" data-my-profile>${icon('user')}View profile</button>
    <button class="btn btn-primary" data-act="friends-add">${icon('users')}Add friends</button></div>` : '';
  // Friends view tabs: the list, or the sync settings (so neither needs scrolling past the other).
  const tab = c.id === 'content' && ['sync', 'board'].includes(S.live.friendsTab) ? S.live.friendsTab : 'friends';
  const displayKey = JSON.stringify([
    tab, c.id, S.view, S.friends, S.live.friendsErr, S.live.friendQuery,
    S.live.showAllFriends, S.friends.some((f) => !live.has(f.code)) && S.live.friendsLoading,
    (S.live.friends || []).map((f) => [f.id, f.status, f.online, f.online ? 0 : f.lastSeen, f.server, f.trackName, f.trackId, f.session, f.inEvent, f.inGame, f.address, f.avatar]),
    st?.service?.connected, st?.service?.name, st?.service?.error, st?.service?.verified, st?.service?.signingIn, st?.service?.needsSignIn, st?.service?.defaultUrl, st?.service?.share,
    st?.serverShare, st?.gameSettings, st?.plugin?.available, st?.plugin?.installed, st?.plugin?.needsUpdate,
    st?.paintSync?.enabled, st?.paintSync?.error,
    st?.paintSync?.received, st?.paintSync?.friends, st?.paintSync?.unlinked, steam.name, steam.avatarData,
  ]);
  // Skip a redraw only while this exact Friends page is still on screen: #content is shared by
  // every page, so the key is kept on the page's own root element, which other pages replace.
  if (c.firstElementChild?._friendsDisplayKey === displayKey) {
    c.querySelectorAll('[data-friend-status]').forEach((label) => {
      const friend = S.friends[Number(label.dataset.friendStatus)];
      if (friend) label.textContent = statusOf(friend)[1];
    });
    const ps = st?.paintSync || {}, syncText = $('[data-sync-label]', c), syncNow = $('[data-sync-now]', c);
    if (syncText) syncText.textContent = syncLabel(ps);
    if (syncNow) syncNow.disabled = !st?.service?.connected || !!ps.busy;
    return;
  }
  const scrollTop = $('.scroller', c)?.scrollTop || 0;
  const searchFocused = document.activeElement?.id === 'friendSearch';
  const selection = searchFocused ? document.activeElement.selectionStart : 0;
  c.innerHTML = `<div class="view"><div class="main">
    <div class="toolbar"><h2>Friends</h2>${c.id === 'content' ? `<div class="seg-tabs"><button class="${tab === 'friends' ? 'active' : ''}" data-friends-tab="friends">${icon('users')}Friends</button><button class="${tab === 'board' ? 'active' : ''}" data-friends-tab="board">${icon('clock')}Leaderboard</button><button class="${tab === 'sync' ? 'active' : ''}" data-friends-tab="sync">${icon('settings')}Sync settings</button></div>` : ''}<div class="grow"></div>
      ${connected ? `<button class="btn btn-icon" data-act="live-friends-refresh" title="Refresh">${icon('refresh')}</button>` : ''}
      ${c.id === 'content' ? '' : `<button class="btn btn-primary" data-act="friends-add">${icon('user')}Add friends</button>`}</div>
    <div class="scroller">${tab === 'board' ? `<div class="fr-page">${alert}${banner}<div id="lapBoard"><div class="loadmore"><div class="spinner"></div></div></div></div></div></div></div>` : tab === 'sync' ? `<div class="fr-page">${alert}${banner}${pluginTip}${featuresTip}${missingTip}${friendSyncTabHtml(st)}<div class="friends-sync-overlay" id="friendsSyncOverlay">${friendProgressHtml()}</div></div></div></div></div>` : `<div class="fr-page fr-layout">
      <aside class="fr-side">${alert}${meCard}${banner}${pluginTip}${featuresTip}${missingTip}${S.view === 'friends' && c.id !== 'content' ? friendSettingsHtml(st) : ''}</aside>
      <section class="fr-main"><div class="friends-sync-overlay" id="friendsSyncOverlay">${friendProgressHtml()}</div>
      ${S.live.friendsErr && connected ? `<div class="notice danger">${icon('alert')}<div>${esc(S.live.friendsErr)}</div></div>` : ''}
      ${S.friends.length
        ? `<div class="friends-list-toolbar"><div class="section-title">Friends · ${S.friends.length}</div><div class="search">${icon('search')}<input id="friendSearch" placeholder="Search friends…" aria-label="Search friends" value="${esc(S.live.friendQuery || '')}"></div></div><div class="fr-list">${visible.map(friendCard).join('') || '<div class="set-card muted">No friends match your search.</div>'}</div>${rows.length > pageSize ? `<button class="btn friends-show-all" data-friends-expand>${S.live.showAllFriends ? 'Show less' : `Show all ${rows.length} friends`}</button>` : ''}`
        : `<div class="fr-empty"><div class="fr-empty-ico">${icon('user')}</div><h3>Ride with your friends</h3>
            <p>Add the people you ride with. You'll see which server and track they're on, join them in one click, and see each other's liveries and gear in game.</p>
            <button class="btn btn-primary" data-act="friends-add">${icon('steam')}Add from Steam friends</button></div>`}
    </section></div></div></div></div>`}`;
  if (c.firstElementChild) c.firstElementChild._friendsDisplayKey = displayKey;
  if (tab === 'board') loadLeaderboard(c);
  const scroll = $('.scroller', c); if (scroll) scroll.scrollTop = scrollTop;
  const search = $('#friendSearch');
  if (search) {
    search.addEventListener('input', () => { S.live.friendQuery = search.value; renderFriends(c); });
    if (searchFocused) { search.focus({ preventScroll: true }); search.setSelectionRange(selection, selection); }
  }
  $('[data-friends-expand]', c)?.addEventListener('click', () => { S.live.showAllFriends = !S.live.showAllFriends; renderFriends(c); });
  c.querySelectorAll?.('[data-friends-tab]').forEach((b) => b.addEventListener('click', () => { S.live.friendsTab = b.dataset.friendsTab; renderFriends(c); }));

  $('#syncedKeep', c)?.addEventListener('change', async (e) => { S.env = await api.invoke('settings:set', { syncedKeepDays: Number(e.target.value) }); toast(Number(e.target.value) ? 'Unused synced gear will be cleaned up' : 'Synced gear is kept', 'ok', 2000); });
  const ps2 = $('#paintSync');
  if (ps2) ps2.addEventListener('change', async () => { S.live.status = await api.invoke('online:paintSync', ps2.checked); renderFriends($('#content')); });
  const sh = $('#liveShare');
  if (sh) sh.addEventListener('change', async () => { S.live.status = await api.invoke('online:share', sh.checked); toast(sh.checked ? 'Friends can see where you ride' : 'Hidden from friends', 'ok', 1800); });
  const ss = $('#serverShare');
  if (ss) ss.addEventListener('change', async () => { S.live.status = await api.invoke('online:serverShare', ss.checked); toast(ss.checked ? 'Riders on your server can sync your gear' : 'Your gear is shared with friends only', 'ok', 2000); });
}

async function renderSync(c) {
  const st = await liveStatus(), ps = st?.paintSync || {}, connected = !!st?.service.connected;
  if (c.id === 'content' && !(S.view === 'online' && S.onlineTab === 'friends')) return;
  c.innerHTML = `<div class="view"><div class="main"><div class="toolbar"><h2>Online</h2>${onlineTabs()}</div><div class="scroller"><div class="fr-page"><div class="section-title">Sync settings</div>${setupCardHtml(st, 'friends')}<div class="fr-settings">${gameSettingsSetHtml(st)}<label class="fr-set"><span><b>Automatic outfit sync</b><span class="muted">Checks every minute for changes to equipped gear and bike paint. Identical files are skipped.</span></span><span class="toggle"><input type="checkbox" id="paintSync" ${ps.enabled ? 'checked' : ''} ${connected ? '' : 'disabled'}><span class="sw"></span></span></label><label class="fr-set"><span><b>Share my riding status</b><span class="muted">Friends who added you back can see your game and server.</span></span><span class="toggle"><input type="checkbox" id="liveShare" ${st?.service.share !== false ? 'checked' : ''} ${connected ? '' : 'disabled'}><span class="sw"></span></span></label><label class="fr-set"><span><b>Share my gear with riders on my server</b><span class="muted">Other app users on the same server can download your free gear and livery when they join, so they see you as you are. Paid items are never shared.</span></span><span class="toggle"><input type="checkbox" id="serverShare" ${st?.serverShare !== false ? 'checked' : ''} ${connected ? '' : 'disabled'}><span class="sw"></span></span></label><div class="fr-set"><span><b>${ps.busy ? 'Checking equipped files…' : ps.at ? `Last synced ${esc(timeAgo(ps.at))}` : 'No sync completed yet'}</b><span class="muted">${ps.error ? esc(ps.error) : 'Only currently equipped gear and the selected bike paint are shared.'}</span></span><button class="btn" data-act="paint-now" ${!connected || ps.busy ? 'disabled' : ''}>Sync now</button></div><div class="fr-set"><span><b>Delete synced gear not used for</b><span class="muted">Each file counts from the last time a friend or a rider on your server needed it. Never while MX Bikes is running; files go to the Recycle Bin.</span></span><select class="input" id="syncedKeep" style="width:auto">${[[7, '1 week'], [14, '2 weeks'], [30, '1 month'], [90, '3 months'], [0, 'Never']].map(([d, l]) => `<option value="${d}" ${Number(S.env?.settings?.syncedKeepDays ?? 30) === d ? 'selected' : ''}>${l}</option>`).join('')}</select></div>${ps.received ? `<div class="fr-set"><span><b>Files downloaded from friends</b><span class="muted">${ps.received} managed files</span></span><button class="btn btn-danger" data-act="paint-remove">Remove downloaded files…</button></div>` : ''}</div><p class="muted">Open friends and their gear from your Steam account at the bottom left.</p><div class="friends-sync-overlay" id="friendsSyncOverlay">${friendProgressHtml()}</div></div></div></div></div>`;
  $('#paintSync', c)?.addEventListener('change', async (e) => { S.live.status = await api.invoke('online:paintSync', e.target.checked); renderSync(c); });
  $('#syncedKeep', c)?.addEventListener('change', async (e) => { S.env = await api.invoke('settings:set', { syncedKeepDays: Number(e.target.value) }); toast(Number(e.target.value) ? 'Unused synced gear will be cleaned up' : 'Synced gear is kept', 'ok', 2000); });
  $('#liveShare', c)?.addEventListener('change', async (e) => { S.live.status = await api.invoke('online:share', e.target.checked); renderSync(c); });
  $('#serverShare', c)?.addEventListener('change', async (e) => { S.live.status = await api.invoke('online:serverShare', e.target.checked); renderSync(c); });
}

// The outfit sync status line; also updated in place, without redrawing the Friends page.
function syncLabel(ps) { return ps.busy ? 'Checking equipped files…' : ps.at ? `Last synced ${timeAgo(ps.at)}` : 'No sync completed yet'; }

function friendSettingsHtml(st) {
  return `<div class="section-title" style="margin-top:26px">Sync settings</div>${setupCardHtml(st, 'friends')}${friendSettingsList(st)}`;
}
// Friends page, Sync settings tab: the setup card and the switches next to each other.
function friendSyncTabHtml(st) {
  return `<div class="fr-sync-tab"><div>${setupCardHtml(st, 'friends')}</div><div>${friendSettingsList(st)}</div></div>`;
}
function friendSettingsList(st) {
  const ps = st?.paintSync || {}, connected = !!st?.service.connected;
  return `<div class="fr-settings">${gameSettingsSetHtml(st)}<label class="fr-set"><span><b>Automatic outfit sync</b><span class="muted">Checks every minute for changes to equipped free gear and bike paint. Identical files are skipped.</span></span><span class="toggle"><input type="checkbox" id="paintSync" ${ps.enabled ? 'checked' : ''} ${connected ? '' : 'disabled'}><span class="sw"></span></span></label><label class="fr-set"><span><b>Share my riding status</b><span class="muted">Friends who added you back can see your game and server.</span></span><span class="toggle"><input type="checkbox" id="liveShare" ${st?.service.share !== false ? 'checked' : ''} ${connected ? '' : 'disabled'}><span class="sw"></span></span></label><label class="fr-set"><span><b>Share my gear with riders on my server</b><span class="muted">Other app users on the same server can download your free gear and livery when they join, so they see you as you are. Paid items are never shared.</span></span><span class="toggle"><input type="checkbox" id="serverShare" ${st?.serverShare !== false ? 'checked' : ''} ${connected ? '' : 'disabled'}><span class="sw"></span></span></label><div class="fr-set"><span><b data-sync-label>${esc(syncLabel(ps))}</b><span class="muted">${ps.error ? esc(ps.error) : 'Paid or shop-protected items are never copied to friends.'}</span></span><button class="btn" data-act="paint-now" data-sync-now ${!connected || ps.busy ? 'disabled' : ''}>Sync now</button></div><div class="fr-set"><span><b>Delete synced gear not used for</b><span class="muted">Each file counts from the last time a friend or a rider on your server needed it. Never while MX Bikes is running; files go to the Recycle Bin.</span></span><select class="input" id="syncedKeep" style="width:auto">${[[7, '1 week'], [14, '2 weeks'], [30, '1 month'], [90, '3 months'], [0, 'Never']].map(([d, l]) => `<option value="${d}" ${Number(S.env?.settings?.syncedKeepDays ?? 30) === d ? 'selected' : ''}>${l}</option>`).join('')}</select></div>${ps.received ? `<div class="fr-set"><span><b>Files downloaded from friends</b><span class="muted">${ps.received} managed files</span></span><button class="btn btn-danger" data-act="paint-remove">Remove downloaded files…</button></div>` : ''}</div>`;
}

async function toggleFriendsPanel() {
  if (S.friendsPanel) { S.friendsPanel.element.remove(); S.friendsPanel = null; return; }
  const element = document.createElement('aside'); element.className = 'friends-panel'; element.setAttribute('aria-label', 'Friends');
  element.innerHTML = '<button class="btn btn-icon btn-ghost friends-panel-close" aria-label="Close friends">' + icon('x') + '</button><div class="friends-panel-body"></div>';
  document.body.appendChild(element);
  const body = $('.friends-panel-body', element); S.friendsPanel = { element, body };
  $('.friends-panel-close', element).addEventListener('click', () => { element.remove(); S.friendsPanel = null; });
  await renderFriends(body);
}

document.addEventListener('click', async (e) => {
  const add = e.target.closest('[data-act="friends-add"]');
  if (add) return addFriendsModal();
  const rm = e.target.closest('[data-friend-remove]');
  if (rm) {
    const i = Number(rm.dataset.friendRemove), f = S.friends[i];
    if (!(await confirmBox('Remove friend', `Remove <b>${esc(f.name)}</b> from your friends?`, 'Remove', true))) return;
    S.friends.splice(i, 1);
    S.friends = await api.invoke('friends:save', S.friends);
    S.live.friends = null;
    rm.closest('.modal-wrap')?.close();
    toast(`Removed <b>${esc(f.name)}</b>`, 'ok', 2500);
    renderFriends($('#content'));
    if (S.friendsPanel?.body) renderFriends(S.friendsPanel.body);
  }
});

document.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-act]');
  const act = a && a.dataset.act;
  if (act === 'open-friends') { go('friends'); return; }
  const busy = (fn) => async () => { const old = a.innerHTML; a.disabled = true; a.innerHTML = '<div class="spinner" style="width:14px;height:14px"></div>'; try { await fn(); } catch (err) { toast(esc(cleanErr(err)), 'err', 7000); } a.disabled = false; a.innerHTML = old; };
  const rerender = () => { S.live.servers = null; S.live.friends = null; S.view === 'friends' ? renderFriends($('#content')) : renderOnline($('#content')); };
  if (act === 'live-plugin-install') return busy(async () => { S.live.status = await api.invoke('online:pluginInstall'); toast('Plugin installed — it starts next time you open MX Bikes', 'ok', 4000); rerender(); })();
  if (act === 'live-plugin-remove') { if (await confirmBox('Remove plugin', 'Remove the CoreMX plugin from your game\'s plugins folder?', 'Remove', true)) busy(async () => { S.live.status = await api.invoke('online:pluginRemove'); rerender(); })(); return; }
  if (act === 'live-connect') return busy(async () => { S.live.status = await api.invoke('online:connect'); toast(S.live.status?.service?.connected ? 'Online' : 'Sign in with Steam to go online', 'ok'); rerender(); })();
  if (act === 'live-signin') return busy(async () => { S.live.status = await api.invoke('online:signIn'); toast('Signed in with Steam', 'ok', 3000); rerender(); })();
  if (act === 'live-signin-cancel') { S.live.status = await api.invoke('online:cancelSignIn'); rerender(); return; }
  if (act === 'paint-now') e.preventDefault();
  if (act === 'paint-now') return busy(async () => { S.live.status = await api.invoke('online:paintSyncNow'); renderFriends($('#content')); })();
  if (act === 'paint-remove') {
    e.preventDefault();
    const n = S.live.status.paintSync.received;
    if (await confirmBox('Remove downloaded gear and paints?', `<b>Up to ${n} files downloaded from friends go to the Recycle Bin.</b><p>Gear you wear on any bike in your profiles, gear you installed yourself, and files you changed are kept. Sync downloads friends' files again when they're needed.</p>`, 'Remove', true)) {
      const r = await api.invoke('online:removeReceived'); S.live.status = r.status; toast(`Moved ${r.removed} file${r.removed === 1 ? '' : 's'} to the Recycle Bin${r.kept ? ` · kept ${r.kept} you use` : ''}`, 'ok', 6000); renderFriends($('#content'));
    }
    return;
  }
  if (act === 'paint-get') { findMod(a.dataset.name); return; }
  if (act === 'live-disconnect') { if (await confirmBox('Go offline', 'Pause online features on this PC? Friends stop seeing you and gear sync pauses. You stay signed in, and it stays offline until you click <b>Offline</b> at the top to go back online.', 'Go offline', true)) busy(async () => { S.live.status = await api.invoke('online:disconnect'); renderRail(); rerender(); })(); return; }
  if (act === 'live-refresh') return busy(async () => {
    // A manual click always bypasses the one-minute cache.  Redraw after the
    // request so the player can see the server-list timestamp change.
    S.live.serversNext = 0;
    await liveStatus(true); drawYouAreOn();
    const changed = await refreshLiveList('servers', true);
    await drawLiveServers();
    toast(changed ? 'Server list refreshed' : 'Showing the latest server list', 'ok', 1800);
  })();
  if (act === 'live-friends-refresh') return busy(async () => {
    S.live.friendsNext = 0;
    S.live.friendsErr = null;
    await refreshLiveList('friends', true);
    await renderFriends($('#content'));
    // The fresh card can show queued files immediately; download them now too.
    api.invoke('online:paintSyncNow').then((st) => { S.live.status = st; renderFriends($('#content')); }).catch((err) => toast(esc(cleanErr(err)), 'err', 7000));
  })();
  if (act === 'live-copy-link') { navigator.clipboard.writeText(`mxbm://join/${a.dataset.addr}`); toast('Join link copied', 'ok', 2000); return; }
  const j = e.target.closest('[data-live-join]');
  if (j) { e.stopPropagation(); const s = S.live.servers.servers[Number(j.dataset.liveJoin)]; return joinLiveServer(s); }
  const address = e.target.closest('[data-live-address]');
  if (address) { e.stopPropagation(); const s = S.live.servers.servers[Number(address.dataset.liveAddress)]; return setLiveServerAddress(s); }
  const f = e.target.closest('[data-live-find]');
  if (f) { e.stopPropagation(); return findTrack(trackLabel(S.live.servers.servers[Number(f.dataset.liveFind)])); }
  const o = e.target.closest('[data-live-open]');
  if (o && !e.target.closest('button')) return openLiveServer(S.live.servers.servers[Number(o.dataset.liveOpen)]);
  const fj = e.target.closest('[data-friend-join]');
  if (fj) {
    const fr = S.friends[Number(fj.dataset.friendJoin)];
    const l = (S.live.friends || []).find((x) => x.id === fr.code);
    if (l && l.address) syncAndJoinFriend(fr, l).catch((err) => toast(esc(cleanErr(err)), 'err', 6500));
  }
});

// Search Get Mods for a model a friend's paint needs.
const BOUND = /tied to your account|account-bound/i;
// Gear a rider couldn't send, fetched from MXB Mods automatically (see src/lib/friend-gear.js).
function findLabel(f) {
  return f.state === 'searching' ? 'Too big or locked to send. Looking for it on MXB Mods…'
    : f.state === 'installing' ? `Installing it from MXB Mods: ${f.title || 'download'}…`
    : f.state === 'installed' ? `Installed ${f.title || 'the MXB Mods download'}, but this item wasn't in it. Find the right one below.`
    : f.state === 'nomatch' ? 'Couldn\'t be sent, and no match found on MXB Mods (CoreMX looks again every 10 minutes). Find it below.'
    : `Couldn't install it from MXB Mods${f.error ? `: ${f.error}` : ''}. Find it below.`;
}
// Only when every automatic option failed: the player's turn.
function findButtons(u, slot) {
  const done = u.find ? ['nomatch', 'failed', 'installed'].includes(u.find.state) : BOUND.test(u.error || '') || !u.source;
  if (!done) return '';
  const page = u.source ? `<button class="btn btn-sm" data-friend-post="${esc(String(u.source.postId))}">Open on MXB Mods</button>` : '';
  const search = slot.value ? `<button class="btn btn-sm" data-friend-find="${esc(slot.value)}">Search Get Mods</button>` : '';
  return page || search ? `<div class="sync-warning">${u.source ? esc(u.source.title) + ' ' : ''}${page}${search}</div>` : '';
}

function findMod(name) {
  S.getSrc = 'free'; S.browse.tab = 'all'; S.browse.query = String(name || '').replace(/[_]+/g, ' '); S.browse.sort = 'relevance';
  S.browse.posts = []; S.browse.page = 0; S.browse.totalPages = 1; S.browse.req = (S.browse.req || 0) + 1;
  go('get');
}

function friendProgressHtml() {
  const ps = S.live.status && S.live.status.paintSync;
  const p = ps && ps.progress;
  if (!ps || !ps.busy || !p) return '';
  const ratio = p.size ? Math.min(1, p.loaded / p.size) : 0;
  const pct = p.total ? Math.min(100, (p.completed + ratio) / p.total * 100) : 0;
  return `<div class="friend-sync-progress" role="status"><div><b>${p.phase === 'checking' && p.total ? 'Checking your outfit on MXB Mods' : 'Checking files'}</b><span>${p.total ? `${p.completed} / ${p.total}` : ''}</span></div><progress max="100" ${p.total ? `value="${pct}"` : ''} aria-label="Outfit sync progress"></progress><div class="muted">${esc(p.label || '')}${p.size ? ` · ${fmtSize(p.loaded)} / ${fmtSize(p.size)}` : ''}</div></div>`;
}

// ---------- Your gear friends can't get yet (v30) ----------
// CoreMX shares gear only as a link to the MXB Mods download that gives exactly your file (checked by
// its fingerprint, from your own installs or every CoreMX rider's). Gear installed another way, or an
// older version than the download gives now, can't reach friends until you reinstall it through CoreMX.
const UNLINKED_SEEN = 'cmx.unlinkedSeen';
function unlinkedRows(ps) { return (ps && Array.isArray(ps.unlinked) ? ps.unlinked : []); }
function unlinkedTipHtml(ps) {
  const rows = unlinkedRows(ps);
  if (!rows.length) return '';
  const old = rows.filter((r) => r.state === 'outdated').length;
  return `<div class="fr-banner tip">${icon('alert')}<div><b>${rows.length} item${rows.length === 1 ? '' : 's'} of your gear can't reach friends yet.</b> ${old ? `${old} ${old === 1 ? 'is' : 'are'} out of date. ` : ''}Reinstall ${rows.length === 1 ? 'it' : 'them'} through CoreMX.</div><button class="btn btn-sm btn-primary" data-unlinked-open>Show list</button></div>`;
}
function unlinkedRowHtml(r, i) {
  const page = r.source && r.source.postId ? `<button class="btn btn-sm btn-primary" data-unlinked-post="${i}">${icon('download')}Reinstall from MXB Mods</button>` : `<button class="btn btn-sm" data-unlinked-find="${esc(r.value || '')}">${icon('search')}Search Get Mods</button>`;
  const why = r.state === 'outdated' ? 'Out of date: its MXB Mods download now gives a newer version.' : r.source && r.source.postId ? 'This copy is not the one its MXB Mods download gives.' : "Not installed through CoreMX, and no CoreMX rider has installed this exact file from MXB Mods yet.";
  const how = r.source && r.source.postId ? 'Open its page, click Delete, then click Install.' : 'Search for the mod on Get Mods, click Delete, then click Install.';
  return `<div class="friend-gear-row"><span class="slot-ico">${icon(GEAR_ICON[r.slot] || 'shirt')}</span><div><b>${esc(r.value || r.label)}</b><div class="muted">${esc(r.label || r.slot)}</div><small class="sync-warning">${esc(why)}</small><small class="muted" style="display:block">${esc(how)}</small><div>${page}</div></div></div>`;
}
function openUnlinked() {
  const rows = unlinkedRows(S.live.status && S.live.status.paintSync);
  if (!rows.length) return;
  const old = rows.filter((r) => r.state === 'outdated');
  const none = rows.filter((r) => r.state !== 'outdated');
  const section = (title, list) => list.length ? `<div class="section-title" style="margin-top:12px">${title}</div><div class="friend-gear-list">${list.map((r) => unlinkedRowHtml(r, rows.indexOf(r))).join('')}</div>` : '';
  const m = modal({ title: 'Gear your friends can’t get yet', size: 'md',
    body: `<p class="muted" style="margin-top:0">CoreMX doesn’t send your files to anyone. Friends get each item from the same MXB Mods download you used, and CoreMX checks it’s the exact same file. These items don’t have such a download yet. For each one, search for the mod on Get Mods, click Delete, then click Install. Your friends get it on the next sync.</p>${section('Out of date', old)}${section('Not installed through CoreMX', none)}`,
    foot: '<button class="btn" data-close>Later</button>' });
  m.addEventListener('click', onUnlinkedClick);
  function onUnlinkedClick(e) {
    const post = e.target.closest('[data-unlinked-post]');
    if (post) { const r = rows[Number(post.dataset.unlinkedPost)]; if (r && r.source) { m.close(); openPost({ id: r.source.postId, title: r.source.title, link: r.source.link, image: r.source.image }); } return; }
    const find = e.target.closest('[data-unlinked-find]');
    if (find) { m.close(); findMod(find.dataset.unlinkedFind); }
  }
}
// Shown once for each new set of items (the first visit, and again when something new can't be shared).
function noteUnlinked(ps) {
  const rows = unlinkedRows(ps);
  if (!rows.length) return;
  const sig = rows.map((r) => `${r.slot}|${r.value}|${r.state}`).sort().join(';');
  let seen = '';
  try { seen = localStorage.getItem(UNLINKED_SEEN) || ''; } catch {}
  const before = new Set(seen.split(';').filter(Boolean));
  if (sig.split(';').every((s) => before.has(s))) return;
  try { localStorage.setItem(UNLINKED_SEEN, [...new Set([...before, ...sig.split(';')])].slice(-200).join(';')); } catch {}
  setTimeout(openUnlinked, 300);
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-unlinked-open]')) openUnlinked(); });

// Saved friends ({ code, name }) get their photo from the online friend list ({ id, avatar }).
function withPhoto(f) { const live = (S.live.friends || []).find((l) => l.id === f.code); return live && live.avatar ? { ...f, avatar: live.avatar } : f; }
// A friend's Steam profile photo, or their first letter.
function friendFace(f) {
  const letter = esc((f.name || '?').slice(0, 1).toUpperCase());
  return /^(https:\/\/avatars\.steamstatic\.com\/[0-9a-f]{40}_full\.jpg|data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+)$/.test(f.avatar || '') ? `<img class="fr-photo" src="${esc(f.avatar)}" alt="" data-letter="${letter}">` : letter;
}
// A photo that doesn't load shows the letter instead (inline handlers are blocked by the page policy).
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('fr-photo')) img.replaceWith(document.createTextNode(img.dataset.letter || '?'));
}, true);

// A friend's item whose MXB Mods download only works in a browser (MediaFire, Google Drive...).
const needsBrowser = (it) => it && it.state === 'linkfailed' && /browser/i.test(it.error || '');
function browserSummary(items) {
  const n = items.filter(needsBrowser).length;
  if (!n) return '';
  return `<div class="fr-paid-summary" role="status"><b>${n} item${n === 1 ? '' : 's'} only download${n === 1 ? 's' : ''} in your browser.</b><div>Click <b>Open in browser</b> on each one below, then the download button on the page that opens. CoreMX installs it by itself.</div></div>`;
}
function paidModsSummary(items) {
  const missing = items.filter((it) => it.state !== 'have' && /paid|store-protected/i.test(it.error || ''));
  if (!missing.length) return '';
  return `<div class="fr-paid-summary" role="status"><b>Rider has ${missing.length} paid mod${missing.length === 1 ? '' : 's'} — not installing.</b><div>If you own and have installed the matching gear, it is used automatically for this rider. Paid files are not transferred through Sync.</div></div>`;
}

// What a slot with nothing to sync means: a paint left at Default on a mod model comes with that
// model; a mod model with no file yet is still being uploaded by the friend's CoreMX.
function unsharedLabel(slot, equipped) {
  const value = slot.value && slot.value !== 'Default' ? slot.value : '';
  const owner = { helmetPaint: 'helmet', gogglesPaint: 'helmet', bootsPaint: 'boots', protectionPaint: 'protection', suitPaint: 'rider', glovesPaint: 'rider' }[slot.slot];
  if (owner && !value) {
    const model = (equipped || []).find((e) => e.slot === owner)?.value || '';
    const stock = !model || /^(default|default_mx|default_sm|full|neck|none)$/i.test(model);
    return stock ? 'Included with the game' : `Comes with the ${owner === 'protection' ? 'protector' : owner === 'rider' ? 'rider model' : owner}`;
  }
  if (['helmet', 'boots', 'protection', 'rider'].includes(slot.slot) && value && !/^(default|default_mx|default_sm|full|neck|none)$/i.test(value)) return 'Not shared yet';
  return value && /Paint$/.test(slot.slot) ? 'Not shared yet' : 'Included with the game';
}
// MX2OEM_2023_Kawasaki_KX250 -> 2023 Kawasaki KX250
function prettyBikeId(id) { return String(id || '').replace(/^(?:MX|SM|EN)[A-Z0-9]*OEM_/i, '').replace(/_/g, ' '); }
// The friend profile's "Needs attention" card: only items that need you, each with what's wrong in
// plain words and one action. null = the item is fine (or being handled by itself).
function friendAttention(slot, item, unavailable, all, who) {
  const value = slot.value || '';
  const findBtn = (label, name) => `<button class="btn btn-sm" data-friend-find="${esc(name || value)}">${icon('search')}${esc(label)}</button>`;
  if (unavailable && unavailable.state !== 'have' && (/paid|store-protected/i.test(unavailable.error || '') || BOUND.test(unavailable.error || ''))) {
    return { reason: 'Paid or locked mod. CoreMX can\'t install it for you.', steps: `Get your own copy from its page and install it. CoreMX then uses your copy for ${who}.`, action: unavailable.source ? `<button class="btn btn-sm btn-primary" data-friend-post="${esc(String(unavailable.source.postId))}">${icon('external')}Install it yourself</button>` : findBtn('Install it yourself') };
  }
  if (item && needsBrowser(item)) return { reason: 'Its download only works in a browser.', steps: 'Click Open in browser, then the download button on the page that opens. CoreMX installs it by itself.', action: `<button class="btn btn-sm btn-primary" data-friend-browser="${esc(item.slot)}" data-name="${esc(item.value || '')}">${icon('external')}Open in browser</button>` };
  if (item && (item.state === 'nolink' || item.state === 'outdated')) {
    return { reason: item.state === 'outdated' ? `${who}'s copy is older than the one on MXB Mods now, so CoreMX can't match it to a download.` : `${who} installed it outside CoreMX, so there's no download link for it.`,
      steps: `${who} needs to install it through CoreMX first: Get Mods → find the mod → Delete → Install. Then you get it by itself on the next sync.`,
      action: `<span class="fp-their">${icon('user')}Up to ${esc(who)}</span>` };
  }
  for (const n of (item && item.needs) || []) {
    if (needInstalling(n, all)) return { busy: true, reason: `Installing ${needKind(n)} ${n.name.replace(/_/g, ' ')}… shows once finished.` };
    const bike = n.kind === 'bike';
    return { reason: `Needs the ${needKind(n)} ${n.name.replace(/_/g, ' ')}, which you don't have.`, steps: `Get the ${bike ? 'bike' : 'model'} first. This paint then installs by itself on the next sync.`, action: findBtn(bike ? 'Get the bike' : 'Get the model', n.name) };
  }
  const find = (item && item.find) || (unavailable && unavailable.state !== 'have' && unavailable.find) || null;
  if (find && find.state === 'failed') return { reason: `Installing it failed${find.error ? `: ${find.error}` : ''}.`, action: '<button class="btn btn-sm" data-friend-retry>' + icon('refresh') + 'Retry</button>' };
  if (find && ['nomatch', 'installed'].includes(find.state)) {
    const src = unavailable && unavailable.source;
    return { reason: find.state === 'installed' ? `${find.title || 'The MXB Mods download'} didn't have this item.` : 'CoreMX couldn\'t find it on MXB Mods.', steps: 'Find the right mod and install it. CoreMX checks the files, then remembers that page for every rider.', action: src ? `<button class="btn btn-sm" data-friend-post="${esc(String(src.postId))}">${icon('external')}Open on MXB Mods</button>` : findBtn('Find it') };
  }
  if (item && (item.state === 'failed' || item.state === 'linkfailed')) return { reason: `Installing it failed${item.error ? `: ${item.error}` : ''}.`, action: '<button class="btn btn-sm" data-friend-retry>' + icon('refresh') + 'Retry</button>' };
  if (unavailable && unavailable.state !== 'have' && !unavailable.source && !unavailable.find && unavailable.error) return { reason: `${who}'s CoreMX couldn't share it: ${unavailable.error}`, action: findBtn('Find it') };
  return null;
}
// A picture for a friend's item: your installed copy's picture, else its MXB Mods picture, else an icon.
function friendItemPic(slot, outfit, item, unavailable) {
  const ico = `<span class="fp-ico">${icon(({ helmet: 'helmet', helmetPaint: 'helmet', gogglesPaint: 'helmet', bikePaint: 'bike', boots: 'boot', bootsPaint: 'boot', glovesPaint: 'glove', protection: 'shield', protectionPaint: 'shield' })[slot.slot] || 'shirt')}</span>`;
  let src = '';
  try {
    const gi = typeof gearItem === 'function' && slot.value ? gearItem(slot.slot, slot.value, { bike: outfit.bike }) : null;
    src = gi && typeof itemImage === 'function' ? itemImage(gi) || '' : '';
  } catch {}
  src = src || (item && item.source && item.source.image) || (unavailable && unavailable.source && unavailable.source.image) || '';
  return src ? `${ico}<img src="${esc(src)}" alt="" loading="lazy">` : ico;
}

// Every slot a friend has equipped, with its file (item), what couldn't be sent (unavailable) and
// what needs you (need, from friendAttention). outfit: a friend's paint-sync report or loadout.
function friendGearRows(outfit, who) {
  if (!outfit) return [];
  const all = [...(outfit.items || []), ...(outfit.unavailable || [])];
  const slots = outfit.equipped && outfit.equipped.length ? outfit.equipped : (outfit.items || []).map((it) => ({ slot: it.slot, label: it.label, value: it.value }));
  return slots.map((slot) => {
    const item = (outfit.items || []).find((it) => it.slot === slot.slot);
    const unavailable = (outfit.unavailable || []).find((it) => it.slot === slot.slot);
    return { slot, item, unavailable, need: friendAttention(slot, item, unavailable, all, who || 'they') };
  });
}
// One short word for a slot's state ([class, word, longer explanation for the tooltip]).
function friendGearChip(r, outfit) {
  const { slot, item, unavailable, need } = r;
  if (need) return need.busy ? ['busy', 'Installing', need.reason] : ['warn', 'Needs you', need.reason];
  if (item) {
    if (item.find && ['nomatch', 'failed', 'installed'].includes(item.find.state)) return ['warn', 'Needs you', findLabel(item.find)];
    switch (item.state) {
      case 'downloaded': return ['ok', 'Installed', 'Installed from MXB Mods'];
      case 'have': return ['ok', 'You have it', 'You already have this file'];
      case 'page': return ['busy', 'Installing', 'Installing from MXB Mods…'];
      case 'ready': return ['busy', 'Next sync', 'Installs from MXB Mods on the next sync'];
      case 'waitsfor': return ['busy', 'Waiting', 'Waits for the bike or model it goes on'];
      case 'name-taken': return ['warn', 'Your version', 'You have a different version installed. Yours is kept.'];
      case 'offline': return ['', 'Later', 'Comes when their CoreMX is open'];
      case 'skipped': return ['', 'Can\'t sync', item.error || 'This file can\'t be synced'];
      default: return ['', 'Shared', ''];
    }
  }
  if (unavailable) {
    if (unavailable.state === 'have') return ['ok', 'You have it', unavailable.included === 'bike' ? 'Comes with the bike, which you have' : 'Already installed'];
    if (unavailable.find && ['searching', 'installing'].includes(unavailable.find.state)) return ['busy', 'Installing', findLabel(unavailable.find)];
    if (unavailable.source) return ['busy', 'From MXB Mods', 'Installs from MXB Mods (see Downloads)'];
    return ['', 'Not shared', unavailable.error || ''];
  }
  const label = unsharedLabel(slot, outfit && outfit.equipped);
  return label === 'Included with the game' ? ['stock', 'Game default', label] : label === 'Not shared yet' ? ['', 'Not shared yet', 'Their CoreMX hasn\'t shared this yet'] : ['stock', label.replace(/^Comes with the /, 'With '), label];
}
// A row in the profile's "Needs you" card: the item, what's wrong, how to get it, and its one action.
function friendNeedHtml(r, outfit, who = '') {
  const n = r.need;
  return `<div class="fp-need${n.busy ? ' busy' : ''}"><span class="fp-pic">${friendItemPic(r.slot, outfit, r.item, r.unavailable)}</span><div class="fp-need-txt"><b>${esc(String(r.slot.value || r.slot.label).replace(/_/g, ' '))}</b><small class="muted">${who ? `${esc(who)} · ` : ''}${esc(r.slot.label || r.slot.slot)}</small><div class="fp-why">${n.busy ? '<span class="spinner"></span>' : ''}${esc(n.reason)}</div>${n.steps ? `<div class="fp-steps">${esc(n.steps)}</div>` : ''}</div>${n.action || ''}</div>`;
}
const FP_GROUPS = [['Bike', ['bikePaint']], ['Helmet', ['helmet', 'helmetPaint', 'gogglesPaint']], ['Rider', ['rider', 'suitPaint', 'glovesPaint']], ['Boots & protection', ['boots', 'bootsPaint', 'protection', 'protectionPaint']]];
// The buttons on a "Needs you" row in the friend profile. Returns true when it handled the click.
function friendNeedClick(e, friend, outfit, { close = () => {}, retry } = {}) {
  if (e.target.closest('[data-friend-retry]')) { retry(); return true; }
  const browserBtn = e.target.closest('[data-friend-browser]');
  if (browserBtn) {
    browserBtn.disabled = true;
    api.invoke('friendGear:browser', browserBtn.dataset.friendBrowser, browserBtn.dataset.name)
      .then((ok) => toast(ok ? 'A browser window opened: click the download button there. It installs by itself.' : 'Sync again first, then try Open in browser.', ok ? 'info' : 'err', 6000))
      .catch((err) => toast(esc(cleanErr(err)), 'err', 6000))
      .finally(() => { setTimeout(() => { browserBtn.disabled = false; }, 4000); });
    return true;
  }
  const find = e.target.closest('[data-friend-find]');
  if (find) { S.othersGearPick = { at: Date.now(), who: friend.name || '' }; close(); findMod(find.dataset.friendFind); return true; }
  const post = e.target.closest('[data-friend-post]');
  if (post) {
    S.othersGearPick = { at: Date.now(), who: friend.name || '' };
    const src = (outfit?.unavailable || []).find((u) => u.source && String(u.source.postId) === post.dataset.friendPost)?.source;
    if (src) { close(); openPost({ id: src.postId, title: src.title, link: src.link, image: src.image }); }
    return true;
  }
  return false;
}
async function openFriendDetails(friend) {
  let outfit = null, loading = true, error = null, syncing = false;
  let viewer = null, previewKey = null, previewRevision = 0, refreshRun = null, lockedParts = [];
  const preview = document.createElement('section');
  preview.className = 'friend-preview';
  preview.innerHTML = `<div class="friend-preview-stage" title="Drag to turn · scroll to zoom · double-click to reset"><div data-friend-canvas></div><div class="friend-preview-state" role="status"></div><button class="btn btn-sm btn-icon fp-reset" data-preview-reset title="Reset view" aria-label="Reset view">${icon('refresh')}</button></div><div class="friend-preview-note muted" role="status"></div>`;
  const disposePreview = () => { previewRevision++; if (viewer) viewer.dispose(); viewer = null; };
  const renderPreview = async () => {
    if (!outfit || !m.isConnected) return;
    const key = JSON.stringify([outfit.bike, outfit.equipped, outfit.items?.map((item) => [item.slot, item.sha256, item.state]), outfit.unavailable]);
    if (previewKey === key) return;
    previewKey = key; disposePreview();
    const revision = previewRevision, state = $('.friend-preview-state', preview), note = $('.friend-preview-note', preview);
    state.hidden = false; state.innerHTML = '<span class="spinner"></span>Loading shared setup…'; note.textContent = '';
    try {
      const scene = await api.invoke('online:friendPreview', friend.code);
      if (!m.isConnected || revision !== previewRevision) return;
      note.textContent = (scene.warnings || []).join(' ');
      const locked = Array.isArray(scene.locked) ? scene.locked.filter((x) => x === 'rider' || x === 'bike') : [];
      if (locked.join() !== lockedParts.join()) { lockedParts = locked; draw(); }
      if (!scene.rider && !scene.bike) { state.textContent = scene.pending ? 'Sync or install the required gear to see this setup.' : '3D preview unavailable for this setup.'; return; }
      if (!window.RiderViewer) throw new Error('The 3D viewer has not loaded. Reopen this friend to try again.');
      viewer = window.RiderViewer.create($('[data-friend-canvas]', preview));
      viewer.loadScene(scene); state.hidden = true;
    } catch (err) {
      if (!m.isConnected || revision !== previewRevision) return;
      if (viewer) viewer.dispose(); viewer = null;
      state.textContent = '3D preview unavailable'; note.textContent = cleanErr(err);
    }
  };
  const m = modal({ title: 'Rider profile', size: 'lg friend-profile', body: '<div class="loadmore"><div class="spinner"></div></div>', foot: `<button class="btn btn-ghost fp-remove" data-friend-remove="${S.friends.indexOf(friend)}">${icon('trash')}Remove friend</button><span class="grow"></span><button class="btn" data-close>Close</button><button class="btn btn-primary" data-sync-friend title="Adds their missing files to your mods folder. Your own outfit stays selected.">${icon('download')}Sync their gear</button>`,
    onClose: () => { disposePreview(); if (S.friendDialog && S.friendDialog.modal === m) S.friendDialog = null; } });
  $('[data-preview-reset]', preview).addEventListener('click', () => viewer?.resetView());
  const drawProgress = () => { const box = $('[data-friend-progress]', m); if (box) box.innerHTML = friendProgressHtml(); };
  const draw = () => {
    if (!m.isConnected) return;
    const l = (S.live.friends || []).find((f) => f.id === friend.code);
    const track = l && (l.trackName || l.trackId);
    const missing = track && !trackHave(l);
    const rows = friendGearRows(outfit, friend.name);
    const needs = rows.filter((r) => r.need && !r.need.busy);
    // Gear grouped like the Rider tab: one line per item, with a short state word (details on hover).
    const gearRow = (r) => {
      const [cls, word, long] = friendGearChip(r, outfit);
      const value = String(r.slot.value || '').replace(/_/g, ' ') || 'Default';
      return `<div class="fp-row"><span class="fp-pic sm">${friendItemPic(r.slot, outfit, r.item, r.unavailable)}</span><div class="fp-row-txt"><small>${esc(r.slot.label || r.slot.slot)}</small><b title="${esc(value)}">${esc(value)}</b></div><span class="fp-chip ${cls}" title="${esc(long || word)}">${cls === 'ok' ? icon('check') : cls === 'busy' ? '<span class="spinner"></span>' : cls === 'warn' ? icon('alert') : ''}${esc(word)}</span></div>`;
    };
    const used = new Set();
    const groups = FP_GROUPS.map(([title, slots]) => {
      const list = rows.filter((r) => slots.includes(r.slot.slot));
      list.forEach((r) => used.add(r));
      const bike = title === 'Bike' && outfit ? prettyBikeId(outfit.bikeName || outfit.bike || '') : '';
      if (!list.length && !bike) return '';
      return `<div class="fp-group"><div class="fp-group-title">${esc(title)}${bike ? ` <span>${esc(bike)}</span>` : ''}</div>${list.map(gearRow).join('')}</div>`;
    });
    const rest = rows.filter((r) => !used.has(r));
    if (rest.length) groups.push(`<div class="fp-group"><div class="fp-group-title">Other</div>${rest.map(gearRow).join('')}</div>`);
    const status = !l ? 'Offline' : l.online ? (l.inEvent ? `On ${l.server || 'a server'}` : l.inGame ? 'In MX Bikes' : 'Online in CoreMX') : `Offline${l.lastSeen ? ` · last seen ${timeAgo(l.lastSeen)}` : ''}`;
    const dot = l && l.online ? (l.inGame || l.inEvent ? 'ride' : 'on') : 'off';
    const join = l && l.inEvent ? (l.address ? `${track && missing ? '<button class="btn" data-friend-track>Download track</button>' : ''}<button class="btn btn-primary" data-friend-modal-join>${icon('play')}${missing ? 'Get track & join' : 'Join'}</button>` : '<span class="muted fp-nojoin">Join from the game\'s server list for now</span>') : '';
    const head = `<div class="fp-head"><div class="fp-av">${friendFace(withPhoto(friend))}<span class="fr-dot ${dot}"></span></div><div class="fp-id"><div class="fp-name">${esc(friend.name || 'Friend')}</div><div class="fp-status ${dot}">${esc(status)}${l && l.inEvent && track ? ` · ${esc(track)}` : ''}${l && l.inEvent && sessionLabel(l) ? ` · ${esc(sessionLabel(l))}` : ''}</div>${l && l.bio ? `<p class="fp-bio">${esc(l.bio)}</p>` : ''}</div>${join ? `<div class="fp-head-act">${join}</div>` : ''}</div>`;
    // A copy on this PC that the creator locked to someone else's Steam account: the game won't load it either.
    const lockedRow = lockedParts.length ? `<div class="fp-need"><span class="fp-pic"><span class="gear-noimg">${icon('lock')}</span></span><div class="fp-need-txt"><b>Locked to another Steam account</b><small class="muted">${esc(friend.name || 'Friend')} · ${lockedParts.includes('rider') && lockedParts.includes('bike') ? 'Rider and bike gear' : lockedParts.includes('bike') ? 'Bike gear' : 'Rider gear'}</small><div class="fp-why">Some of their gear on your PC is a copy the creator locked to another player's Steam account. MX Bikes won't load it for you, so it can't be shown here.</div><div class="fp-steps">Get your own copy from the creator (buy or download it with your account), then install that one in place of the copy you have.</div></div></div>` : '';
    const needCount = needs.length + (lockedRow ? 1 : 0);
    const needCard = needCount
      ? `<div class="fp-attention"><div class="fp-attention-head">${icon('alert')}<b>Needs you</b><span class="muted">${needCount} item${needCount === 1 ? '' : 's'}</span></div>${lockedRow}${needs.map((r) => friendNeedHtml(r, outfit)).join('')}</div>` : '';
    const synced = outfit && !needCount && !rows.some((r) => r.need?.busy || ['page', 'ready', 'waitsfor'].includes(r.item?.state));
    $('.modal-body', m).innerHTML = `<div class="fp">${head}<div data-friend-progress>${friendProgressHtml()}</div>${error ? `<div class="notice danger">${icon('alert')}<div>${esc(error)}</div></div>` : ''}${loading ? '<div class="loadmore"><div class="spinner"></div></div>' : outfit
      ? `${needCard}<div class="fp-body"><div class="fp-left"></div><div class="fp-right"><div class="fp-gear-head"><b>Equipped</b><span class="muted">shared ${esc(timeAgo(outfit.at))}</span>${synced ? `<span class="fp-chip ok">${icon('check')}All synced</span>` : ''}</div>${groups.join('') || '<div class="muted">Nothing equipped.</div>'}</div></div>`
      : '<div class="set-card muted">No outfit shared yet. Both riders need the latest CoreMX, gear sync turned on, and to add each other as friends.</div>'}</div>`;
    const left = $('.fp-left', m);
    if (left) { left.append(preview); renderPreview(); }
    const button = $('[data-sync-friend]', m);
    button.disabled = loading || syncing || !outfit || !S.live.status?.service.connected;
    button.innerHTML = syncing ? '<span class="spinner"></span>Syncing…' : `${icon('download')}Sync their gear`;
  };
  const refresh = (forcePreview = false) => {
    if (forcePreview) previewKey = null;
    if (refreshRun || !m.isConnected) return refreshRun;
    refreshRun = (async () => {
      try { outfit = await api.invoke('online:friendLoadout', friend.code); error = null; }
      catch (e) { error = cleanErr(e); }
      loading = false; draw();
    })().finally(() => { refreshRun = null; });
    return refreshRun;
  };
  S.friendDialog = { id: friend.code, modal: m, progress: drawProgress, redraw: draw, refresh };
  $('[data-sync-friend]', m).addEventListener('click', async () => {
    syncing = true; error = null; draw();
    try {
      S.live.status = await api.invoke('online:paintSyncNow', friend.code);
      const ps = S.live.status.paintSync;
      if (ps.error) throw new Error(ps.error);
      const result = (ps.friends || []).find((f) => f.id === friend.code);
      const attention = result ? result.items.filter((it) => ['failed', 'linkfailed', 'nolink', 'outdated', 'name-taken', 'skipped'].includes(it.state)) : [];
      const count = result && result.items.filter((it) => it.state === 'page' || it.state === 'downloaded').length || 0;
      // Name what needs attention and why (the list shows the same item in yellow).
      const why = (it) => it.state === 'nolink' ? `${esc(friend.name || 'they')} needs to reinstall it through CoreMX` : it.state === 'outdated' ? 'their copy is out of date' : it.state === 'name-taken' ? 'you have a different version' : "couldn't be installed";
      const named = attention.slice(0, 2).map((it) => `<b>${esc(it.value || it.label)}</b>: ${why(it)}`).join(' · ') + (attention.length > 2 ? ` · and ${attention.length - 2} more` : '');
      toast(attention.length ? named : count ? `Installing ${count} missing item${count === 1 ? '' : 's'} from MXB Mods (see Downloads)` : 'You already have the equipped files', attention.length ? 'info' : 'ok', 6000);
      S.gearThumbs.clear();
    } catch (e) { error = cleanErr(e); }
    syncing = false;
    const savedError = error; await refresh(); if (savedError) { error = savedError; draw(); }
  });
  $('.modal-body', m).addEventListener('click', (e) => {
    if (friendNeedClick(e, friend, outfit, { close: () => m.close(), retry: () => $('[data-sync-friend]', m)?.click() })) return;
    const l = (S.live.friends || []).find((f) => f.id === friend.code);
    if (e.target.closest('[data-friend-track]')) { m.close(); findFriendTrack(friend, l); }
    if (e.target.closest('[data-friend-modal-join]') && l) {
      m.close();
      syncAndJoinFriend(friend, l).catch((err) => toast(esc(cleanErr(err)), 'err', 6500));
    }
  });
  draw(); await refresh();
}

async function findFriendTrack(friend, session, joinAfter = false) {
  const name = session && (session.trackName || session.trackId);
  if (!name) return;
  const m = modal({ title: `Download track — ${esc(name)}`, body: '<div class="loadmore"><div class="spinner"></div></div>', foot: '<button class="btn" data-close>Cancel</button>' });
  try {
    const { posts } = await api.invoke('library:imageCandidates', { query: name, tab: 'tracks', source: 'all' });
    if (!m.isConnected) return;
    const results = posts.slice(0, 12);
    $('.modal-body', m).innerHTML = `<p class="muted">Choose the matching version from the creator's download page. Store purchases use the store's normal download process.</p><div class="friend-track-results">${results.map((p, i) => `<button class="friend-track-result" data-track-result="${i}">${p.image ? `<img src="${esc(p.image)}" alt="">` : ''}<span><b>${esc(p.title)}</b><small>${esc(p.source)}${p.matchReliable ? ' · Best match' : ' · Check version'}</small></span>${icon('chevron')}</button>`).join('') || '<div class="muted">No matching download pages found. Try searching Get Mods with a shorter track name.</div>'}</div>`;
    $('.modal-body', m).addEventListener('click', (e) => {
      const button = e.target.closest('[data-track-result]'); if (!button) return;
      const p = results[Number(button.dataset.trackResult)];
      if (joinAfter) { S.pendingFriendJoin = { friendId: friend.code, address: session.address, track: name, trackId: session.trackId || '', server: session.server, at: Date.now() }; toast('Install the matching track, then the app will join your friend', 'info', 6000); }
      m.close();
      if (p.source === 'mxb-mods') openPost(p);
      else { S.shop.id = p.source === 'MX Bikes Shop' ? 'mxbs' : 'hub'; openProduct(p); }
    });
  } catch (e) { if (m.isConnected) $('.modal-body', m).textContent = cleanErr(e); }
}

// Joining a friend is deliberately a small preflight, not just a direct
// connect: their current free gear, livery and tyre files are checked first,
// then their current track is handled before MX Bikes launches.
async function syncAndJoinFriend(friend, session) {
  if (!session?.address) throw new Error('This server address is not known yet. Join it once from the game server list, or save the matching address.');
  // Bikes the riders there use that you don't have (the friend's server row has the rider list).
  if (typeof bikeCheck !== 'undefined') {
    const row = ((await api.invoke('online:servers').catch(() => null))?.servers || []).find((r) => r.address === session.address || r.name && session.server && r.name.toLowerCase() === String(session.server).toLowerCase());
    const result = row?.riders?.length ? bikeCheck.check(row.riders, installedBikeNames()) : null;
    if (result?.missing.length && !(await missingBikesDialog(row, result))) return;
  }
  toast(`Checking ${esc(friend.name)}'s current gear…`, 'info', 2200);
  S.live.status = await api.invoke('online:paintSyncNow', friend.code);
  const sync = S.live.status.paintSync || {};
  if (sync.error) throw new Error(sync.error);
  const report = (sync.friends || []).find((entry) => entry.id === friend.code);
  const problems = report?.items?.filter((item) => ['failed', 'name-taken', 'skipped'].includes(item.state)).length || 0;
  if (problems) toast(`${problems} of ${friend.name}'s files need attention — open Gear & sync for details`, 'info', 5000);
  else toast(`Checked ${friend.name}'s current free gear and tyres`, 'ok', 1800);
  // Sync may take long enough for the host's endpoint or the friend's session to change.
  let latest = null;
  try { latest = await api.invoke('online:friends'); }
  catch { toast('Could not refresh your friend’s address; trying the last known one.', 'info', 5000); }
  if (latest) {
    const current = latest.find((entry) => entry.id === friend.code);
    if (!current?.online || !current.server || !current.address || current.server !== session.server) {
      throw new Error('Your friend changed or left the server. Refresh Friends before joining.');
    }
    session = current;
  }
  const track = session.trackName || session.trackId;
  if (track && !trackHave(session)) return findFriendTrack(friend, session, true);
  return joinServer(session.address, { name: session.server, address: session.address, track, trackId: session.trackId || '' });
}

async function checkFriendTrackJoin() {
  const pending = S.pendingFriendJoin;
  if (!pending || Date.now() - pending.at > 30 * 60 * 1000) { S.pendingFriendJoin = null; return; }
  if (!trackInstalled(pending.track) && !trackInstalled(pending.trackId)) return;
  S.pendingFriendJoin = null;
  const friends = await api.invoke('online:friends');
  const friend = friends.find((f) => f.id === pending.friendId);
  if (!friend || !friend.online || friend.address !== pending.address || (friend.trackName || friend.trackId) !== pending.track) { toast('Track installed. Your friend changed session — open their profile to join.', 'info', 6000); return; }
  await joinServer(pending.address, { name: pending.server, track: pending.track, trackId: pending.trackId });
}

document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-friend-details]');
  const row = e.target.closest('[data-friend-open]');
  if (button || row && !e.target.closest('button,a')) {
    const friend = S.friends[Number(button ? button.dataset.friendDetails : row.dataset.friendOpen)];
    if (friend) openFriendDetails(friend);
  }
});

setInterval(async () => {
  const tab = S.onlineTab;
  if ((!S.friendsPanel && (S.view !== 'online' || !['friends', 'servers'].includes(tab))) || !S.live.status?.service.connected || S.live.polling) return;
  S.live.polling = true;
  try {
    if (S.friendsPanel) { const changed = await refreshLiveList('friends'); if (changed && S.friendsPanel) await renderFriends(S.friendsPanel.body); S.friendDialog?.redraw(); }
    if (S.view !== 'online' || S.onlineTab !== 'servers') return;
    const changed = await refreshLiveList('servers'); if (changed && S.view === 'online' && S.onlineTab === 'servers') await drawLiveServers();
  }
  finally { S.live.polling = false; }
}, 15000);

// ---------- Your own profile: what friends see, and your bio ----------
async function openMyProfile() {
  const st = S.live.status, steam = S.accounts?.steam || {};
  const connected = !!st?.service?.connected;
  const m = modal({ title: 'Your profile', size: 'md', body: '<div class="loadmore"><div class="spinner"></div></div>', foot: '<span class="grow"></span><button class="btn" data-close>Close</button>' });
  let acc = null;
  try { acc = await api.invoke('online:account'); } catch {}
  if (!m.isConnected) return;
  const ps = st?.paintSync, unlinked = unlinkedRows(ps);
  const d = st?.service?.device;
  const status = !connected ? (st?.service?.offline ? 'Offline (paused on this PC)' : 'Not signed in') : st?.presence?.inEvent ? `On ${st.presence.server || 'a server'}` : st?.game?.running ? 'In MX Bikes' : 'Online in CoreMX';
  const canBio = connected && !!acc;
  $('.modal-body', m).innerHTML = `<div class="fp">
    <div class="fp-head"><div class="fp-av">${steam.avatarData ? `<img src="${esc(steam.avatarData)}" alt="">` : icon('steam')}<span class="fr-dot ${connected ? 'ride' : 'off'}"></span></div><div class="fp-id"><div class="fp-name">${esc(steam.name || st?.service?.name || 'You')}</div><div class="fp-status ${connected ? 'on' : ''}">${esc(status)}</div>${d && !d.active && d.activeName ? `<div class="fp-steps">Rider sync is on ${esc(d.activeName)}.</div>` : ''}</div></div>
    <div class="bio-edit"><label for="bioText"><b>Bio</b> <span class="muted">Only your CoreMX friends see it.</span></label>
      <textarea id="bioText" maxlength="200" rows="3" placeholder="${canBio ? 'A line about you: where you ride, your number, your bike…' : connected ? 'Bios need the latest CoreMX service.' : 'Go online to write a bio.'}" ${canBio ? '' : 'disabled'}>${esc(acc?.bio || '')}</textarea>
      <div class="bio-foot"><span class="muted" id="bioCount">${(acc?.bio || '').length} / 200</span><button class="btn btn-primary btn-sm" data-bio-save disabled>Save bio</button></div></div>
    <div class="fp-gear-head"><b>Your gear for friends</b></div>
    ${unlinked.length ? `<div class="fp-attention"><div class="fp-attention-head">${icon('alert')}<b>Friends can't get ${unlinked.length} item${unlinked.length === 1 ? '' : 's'} yet</b></div><div class="fp-steps">Reinstall ${unlinked.length === 1 ? 'it' : 'them'} through CoreMX so friends get the same file.</div><div><button class="btn btn-sm btn-primary" data-unlinked-open>Show list</button></div></div>` : connected ? `<div class="fp-allgood">${icon('check')}Friends can get all the gear you wear</div>` : '<div class="muted">Go online to share your gear with friends.</div>'}
  </div>`;
  const text = $('#bioText', m), count = $('#bioCount', m), save = $('[data-bio-save]', m);
  let saved = acc?.bio || '';
  text.addEventListener('input', () => { count.textContent = `${text.value.length} / 200`; count.classList.toggle('warn', text.value.length >= 190); save.disabled = text.value.trim() === saved; });
  save.addEventListener('click', async () => {
    save.disabled = true;
    try { saved = await api.invoke('online:setBio', text.value); text.value = saved; count.textContent = `${saved.length} / 200`; toast('Bio saved', 'ok', 2500); }
    catch (err) { toast(esc(cleanErr(err)), 'err', 6000); save.disabled = false; }
  });
  m.addEventListener('click', (e) => { if (e.target.closest('[data-unlinked-open]')) m.close(); });
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-my-profile]')) openMyProfile(); });

// ---------- Add friends popup: Steam friends list, or a friend code ----------
async function addFriendsModal() {
  const steam = S.accounts.steam || {};
  const selfCode = steam.steamId || S.live.status?.service.id;
  const m = modal({
    title: 'Add friends', size: 'sm',
    body: `<div class="seg-tabs" style="margin:0 0 12px"><button class="active" data-af-tab="steam">${icon('steam')}Steam friends</button><button data-af-tab="code">${icon('key')}Friend code</button></div>
      <div id="afBody"></div>`,
    foot: /^7656119\d{10}$/.test(selfCode || '') ? '<span class="grow">Preview your own status and gear.</span><button class="btn" data-add-self>Add myself</button>' : '',
    onClose: () => { if (S.friendsPanel?.body) renderFriends(S.friendsPanel.body); },
  });
  let list = null;
  const added = () => new Set((S.friends || []).map((f) => f.code));
  const addOne = async (name, code) => {
    if (added().has(code)) { toast(`${esc(name)} is already a friend`, 'info', 1600); return; }
    S.friends.push({ name, code, addedAt: Date.now() });
    S.friends = await api.invoke('friends:save', S.friends);
    S.live.friends = null;
    S.live.friendsNext = 0;
    toast(`Added <b>${esc(name)}</b>`, 'ok', 1600);
  };
  $('[data-add-self]', m)?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await addOne(`${steam.name || S.live.status?.service.name || 'My profile'} (you)`, selfCode); m.close(); }
    catch (err) { e.target.disabled = false; toast(esc(cleanErr(err)), 'err'); }
  });

  const showSteam = async () => {
    const box = $('#afBody', m);
    if (!list) {
      box.innerHTML = '<div class="loadmore"><div class="spinner"></div></div>';
      try { list = await api.invoke('online:steamFriends'); } catch (e) { box.innerHTML = `<div class="notice danger">${esc(cleanErr(e))}</div>`; return; }
    }
    if (!list.length) { box.innerHTML = '<div class="muted" style="padding:24px;text-align:center">No Steam friends found on this PC.<br>Make sure Steam is signed in, or use a friend code.</div>'; return; }
    box.innerHTML = `<div class="search" style="margin-bottom:10px">${icon('search')}<input id="sfQ" placeholder="Search your Steam friends…" style="width:100%"></div><div class="opt-list" id="sfList"></div>`;
    const draw = () => {
      const q = $('#sfQ', m).value.toLowerCase();
      const have = added();
      const xs = list.filter((f) => f.name.toLowerCase().includes(q)).sort((a, b) => (b.onService - a.onService) || a.name.localeCompare(b.name));
      $('#sfList', m).innerHTML = xs.map((f) => `<div class="opt" style="cursor:default"><span class="fr-av sm">${friendFace(f)}</span>
        <span class="opt-txt"><span>${esc(f.name)}</span><span class="muted">${f.onService ? 'Uses CoreMX' : "Hasn't installed the app yet"}</span></span>
        ${have.has(f.steamId) ? `<span class="badge ok" style="position:static">${icon('check')}Added</span>` : `<button class="btn btn-sm ${f.onService ? 'btn-primary' : ''}" data-sf-add="${esc(f.steamId)}">Add</button>`}</div>`).join('') || '<div class="muted" style="padding:20px;text-align:center">No matches</div>';
    };
    $('#sfQ', m).addEventListener('input', draw);
    $('#sfList', m).addEventListener('click', async (e) => {
      const b = e.target.closest('[data-sf-add]');
      if (!b) return;
      const f = list.find((x) => x.steamId === b.dataset.sfAdd);
      await addOne(f.name, f.steamId);
      draw();
    });
    draw();
    setTimeout(() => $('#sfQ', m) && $('#sfQ', m).focus(), 50);
  };

  const showCode = () => {
    $('#afBody', m).innerHTML = `<p class="muted" style="margin:0 0 12px;font-size:13px">Ask your friend for their friend code — it's in their app under <b>Online → Friends → Sharing</b>.</p>
      <div class="field" style="margin-bottom:10px"><label>Their name</label><input class="input" id="afName" placeholder="What you call them" style="width:100%"></div>
      <div class="field" style="margin-bottom:14px"><label>Friend code</label><input class="input mono" id="afCode" placeholder="7656119…" style="width:100%" spellcheck="false"></div>
      <button class="btn btn-primary" id="afAdd" style="width:100%;justify-content:center">${icon('user')}Add friend</button>
      ${steam.found ? `<div class="fr-mycode"><span class="muted">Your code</span><span class="mono">${esc(steam.steamId)}</span><button class="btn btn-sm" data-act="copy-steamid">${icon('copy')}Copy</button></div>` : ''}`;
    $('#afAdd', m).addEventListener('click', async () => {
      const name = $('#afName', m).value.trim(), code = $('#afCode', m).value.replace(/\s+/g, '');
      if (!/^7656119\d{10}$/.test(code)) { toast('A friend code is a 17-digit number starting with 7656119', 'err', 3500); return; }
      await addOne(name || 'Friend', code);
      $('#afName', m).value = ''; $('#afCode', m).value = '';
    });
    setTimeout(() => $('#afName', m).focus(), 50);
  };

  m.addEventListener('click', (e) => {
    const t = e.target.closest('[data-af-tab]');
    if (!t) return;
    $$('[data-af-tab]', m).forEach((b) => b.classList.toggle('active', b === t));
    if (t.dataset.afTab === 'steam') showSteam(); else showCode();
  });
  showSteam();
}

// ---------- Restoring your last gear (a new or reset PC) ----------
// main.js offers it once, on a PC whose rider wears only stock gear, when the service kept the outfit
// your CoreMX last shared. Shown once setup is finished. Download & equip gets the bike (its OEM pack,
// or Get Mods for a mod bike) and every item, waits for all of them (Open in browser where needed),
// then puts them on your rider in the Rider tab as unapplied changes: Apply writes them to MX Bikes.
const OEM_PACK_OF = (bike) => {
  const m = String(bike || '').match(/^(MX\w*?|SM\w*?|EN\w*?|FR\w*?)OEM_/i);
  if (!m) return null;
  const p = m[1].toUpperCase();
  return p.startsWith('SM') ? 'sm' : p.startsWith('EN') ? 'enduro' : p.startsWith('FR') ? 'freeride' : 'mx';
};
let gearRestoreOpen = false, gearRestoreBikeWatch = null;
async function maybeOfferGearRestore() {
  if (gearRestoreOpen || !S.env?.settings?.setupDone || $('#setup')) return;
  let v;
  try { v = await api.invoke('gearRestore:get'); } catch { return; }
  if (!v || gearRestoreOpen || $('#setup')) return;
  showGearRestore(v);
}
api.on('gearRestore:offer', () => maybeOfferGearRestore());

// Your saved game settings in the restore window: what they are, and a button that writes them.
function gameSettingsCardHtml(sv) {
  if (!sv) return '';
  const when = sv.at ? ` · saved ${esc(timeAgo(sv.at))}${sv.pc ? ` on ${esc(sv.pc)}` : ''}` : '';
  return `<div class="set-card gs-card"><div><b>${icon('settings')}Your game settings</b><span class="muted">${when}</span></div>
    <div class="muted gs-parts">${esc((sv.parts || []).join(' · ') || 'Game options')}</div>
    <p class="muted gs-note">Puts them in MX Bikes on this PC. Close MX Bikes first. The settings this PC has now are kept as a backup, and graphics aren't changed.</p>
    ${sv.appliedAt ? `<div class="notice info">${icon('info')}<div>Applied before, except your controller bindings: this PC hadn't seen your controller yet. Plug it in, start MX Bikes once, close it, then apply again.</div></div>` : ''}
    <div class="gs-act"><button class="btn btn-sm btn-primary" data-gs-apply>${icon('download')}${sv.appliedAt ? 'Apply again' : 'Apply settings'}</button><span class="muted" data-gs-result role="status"></span></div></div>`;
}
async function applyGameSettings(card) {
  const btn = $('[data-gs-apply]', card), out = $('[data-gs-result]', card);
  btn.disabled = true; out.textContent = 'Applying…';
  try {
    const r = await api.invoke('gameSettings:apply');
    if (r.again) {
      out.textContent = '';
      btn.disabled = false; btn.innerHTML = `${icon('download')}Apply again`;
      toast(`Settings applied to ${esc(r.profile)}. Your controller isn't known on this PC yet, so its bindings kept what this PC had: plug it in, start MX Bikes once, close it, then click Apply again.`, 'info', 12000);
      return 'again';
    }
    out.innerHTML = `${icon('check')} Applied to ${esc(r.profile)}`;
    btn.remove();
    toast(`Your game settings are in MX Bikes${r.kept ? `. ${r.kept} binding${r.kept === 1 ? '' : 's'} for a controller this PC doesn't have kept what it had` : ''}.`, 'ok', 7000);
    return 'done';
  } catch (err) {
    btn.disabled = false; out.textContent = '';
    toast(esc(cleanErr(err)), 'err', 7000);
    return null;
  }
}

// Only your saved settings to restore (the gear was already decided, or there was none).
function showSettingsRestore(v) {
  gearRestoreOpen = true;
  const m = modal({
    title: `${icon('settings')} Welcome back${v.name ? ', ' + esc(v.name) : ''}`, size: 'sm',
    onClose: () => { gearRestoreOpen = false; },
    body: `<p style="margin-top:0">CoreMX kept your MX Bikes settings. Put them on this PC?</p>${gameSettingsCardHtml(v.settings)}`,
    foot: '<button class="btn" data-gs-skip>No thanks</button><span class="grow"></span><button class="btn" data-close>Later</button>',
  });
  m.addEventListener('click', async (e) => {
    if (e.target.closest('[data-gs-skip]')) { api.invoke('gameSettings:skip').catch(() => {}); m.close(); toast('OK. CoreMX won\'t ask again on this PC.', 'info', 4000); return; }
    const card = e.target.closest('.gs-card');
    if (card && e.target.closest('[data-gs-apply]')) { if (await applyGameSettings(card) === 'done') setTimeout(() => m.close(), 1500); }
  });
}

// Asked once per Steam account (when nothing is stored for it): may CoreMX keep your game settings?
let gameSettingsAsked = false;
async function maybeAskGameSettings() {
  if (gameSettingsAsked || gearRestoreOpen || !S.env?.settings?.setupDone || $('#setup') || $('.modal-wrap')) return;
  let ask = false;
  try { ask = await api.invoke('gameSettings:shouldAsk'); } catch { return; }
  if (!ask || gameSettingsAsked || gearRestoreOpen || $('.modal-wrap')) return;
  gameSettingsAsked = true;
  const m = modal({
    title: `${icon('settings')} Back up your game settings?`, size: 'sm',
    body: `<p style="margin-top:0">CoreMX can keep a copy of your MX Bikes settings with your account. If you get a new PC or reset this one, CoreMX offers to put them back, so you don't set everything up again.</p>
      <div class="set-card"><b>What's saved</b><ul class="gs-list"><li>Every control binding, with its deadzone, sensitivity and curve</li><li>Assists, riding style and controller options</li><li>Camera, sound and game options</li></ul>
      <b>Not saved</b><ul class="gs-list"><li>Graphics (each PC has its own)</li><li>Your gear (CoreMX already restores that)</li></ul></div>
      <p class="muted">Only you can get them back; friends never see them. When you change something, the PC you ride on saves the change. Turn it off any time in Friends → Sync settings, which also deletes the saved copy.</p>`,
    foot: '<button class="btn" data-gs-no>Skip</button><span class="grow"></span><button class="btn btn-primary" data-gs-yes>Save my settings</button>',
  });
  const answer = async (on) => {
    $$('button', m).forEach((b) => { b.disabled = true; });
    try {
      S.live.status = await api.invoke('gameSettings:consent', on);
      toast(on ? 'Your game settings are saved with your account' : 'OK. Turn it on any time in Friends → Sync settings.', on ? 'ok' : 'info', 5000);
    } catch (err) { toast(esc(cleanErr(err)), 'err', 7000); }
    m.close();
  };
  $('[data-gs-yes]', m).addEventListener('click', () => answer(true));
  $('[data-gs-no]', m).addEventListener('click', () => answer(false));
}
setInterval(() => maybeAskGameSettings(), 5 * 60 * 1000);

// Friends → Sync settings: keeping your game settings, and saving them again now.
function gameSettingsSetHtml(st) {
  const g = st?.gameSettings, connected = !!st?.service?.connected;
  if (g === 'unsupported') return '<div class="fr-set"><span><b>Back up my game settings</b><span class="muted">Needs the CoreMX service updated to version 34.</span></span></div>';
  return `<label class="fr-set"><span><b>Back up my game settings</b><span class="muted">Controls, assists, riding style, camera and sound, kept with your account so a new or reset PC can put them back. Only you can get them. Graphics stay on each PC.</span></span><span class="toggle"><input type="checkbox" data-gs-toggle ${g === 'on' ? 'checked' : ''} ${connected && g ? '' : 'disabled'}><span class="sw"></span></span></label>${g === 'on' ? `<div class="fr-set"><span><b>Save my game settings again</b><span class="muted">Changed your controls or assists? Saves what this PC has now. The PC you ride on also saves changes by itself.</span></span><button class="btn" data-gs-save ${connected ? '' : 'disabled'}>Save now</button></div>` : ''}`;
}
document.addEventListener('change', async (e) => {
  const t = e.target.closest?.('[data-gs-toggle]');
  if (!t) return;
  const on = t.checked;
  if (!on && !await confirmBox('Stop backing up your game settings?', '<p>The copy kept with your account is deleted. Your settings on this PC stay as they are.</p>', 'Delete the copy', true)) { t.checked = true; return; }
  t.disabled = true;
  try {
    S.live.status = await api.invoke('gameSettings:consent', on);
    toast(on ? 'Your game settings are saved with your account' : 'The saved copy of your game settings was deleted', 'ok', 4000);
  } catch (err) { t.checked = !on; toast(esc(cleanErr(err)), 'err', 7000); }
  t.disabled = false;
  if (S.view === 'friends') renderFriends($('#content'));
  else if (S.view === 'online' && S.onlineTab === 'friends') renderSync($('#content'));
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-gs-save]');
  if (!b) return;
  b.disabled = true;
  try {
    const saved = await api.invoke('gameSettings:saveNow');
    toast(saved ? 'Saved your current game settings' : 'Your other PC is the active one, so it saves your settings. Launch MX Bikes here (or Use this PC) to save from this one.', saved ? 'ok' : 'info', 7000);
  } catch (err) { toast(esc(cleanErr(err)), 'err', 7000); }
  b.disabled = false;
});

function showGearRestore(v) {
  if (!v.gear) return showSettingsRestore(v);
  gearRestoreOpen = true;
  clearInterval(gearRestoreBikeWatch); gearRestoreBikeWatch = null;
  const pack = OEM_PACK_OF(v.bike);
  const bikeTitle = prettyBikeId(v.bikeName || v.bike);
  const gear = (v.equipped || []).filter((e) => !e.stock && e.slot !== 'tyreBase' && e.value && e.value !== 'None');
  const bikeButton = () => pack ? `<button class="btn btn-sm btn-primary" data-gr-pack>${icon('download')}Get ${esc(PACK_NAMES[pack] || 'OEM')} bikes</button>` : `<button class="btn btn-sm" data-gr-find>${icon('search')}Find in Get Mods</button>`;
  let stop = false, waiting = false;
  const m = modal({
    title: `${icon('rider')} Welcome back${v.name ? ', ' + esc(v.name) : ''}`, size: 'sm',
    onClose: () => { stop = true; gearRestoreOpen = false; if (waiting) toast('Finish it later: CoreMX asks again next time it starts. What has already installed stays.', 'info', 6000); },
    body: `<p style="margin-top:0">CoreMX kept the gear you last used${v.at ? ` (${esc(timeAgo(v.at))})` : ''}. Download it and put it on your rider?</p>
      <div class="set-card" style="margin:10px 0"><b>${esc(bikeTitle)}</b>${v.haveBike ? ` <span style="color:var(--ok)">${icon('check')} installed</span>` : ` <span style="color:var(--warn)">not installed</span>`}
        <ul style="margin:6px 0 0 18px">${gear.map((e) => `<li>${esc(e.label)}: <span class="muted">${esc(String(e.value).replace(/_/g, ' '))}</span></li>`).join('') || '<li class="muted">Stock gear</li>'}</ul></div>
      ${v.haveBike ? '' : `<div class="notice info">${icon('info')}<div>You don't have this bike yet. ${pack ? `It comes in the official ${esc(PACK_NAMES[pack] || 'OEM')} pack: CoreMX downloads just the bikes you're missing.` : 'It is a mod bike: find it in Get Mods.'} Its livery and gear wait for it.</div></div>`}
      ${gameSettingsCardHtml(v.settings)}
      <p class="muted">CoreMX waits until every item is installed, then puts them on your rider in the Rider tab. Nothing changes in MX Bikes until you press Apply.</p>
      <div class="sr-list"></div><div class="sr-progress muted" hidden></div>`,
    foot: `<button class="btn" data-gr-no>No thanks</button><span class="grow"></span><button class="btn btn-primary" data-gr-go>${icon('download')}Download & equip</button>`,
  });
  const findBike = () => {
    m.close();
    S.getSrc = 'free'; S.browse.tab = 'all'; S.browse.query = v.bikeName || v.bike; S.browse.sort = 'relevance';
    S.browse.posts = []; S.browse.page = 0; S.browse.totalPages = 1; S.browse.req = (S.browse.req || 0) + 1;
    go('get');
    toast('Install the bike, then CoreMX picks up your gear again.', 'info', 7000);
    // Back to the restore once the bike is in (checked every 5 seconds while the offer stands).
    gearRestoreBikeWatch = setInterval(async () => {
      if (gearRestoreOpen) return;
      const have = await api.invoke('gearRestore:haveBike').catch(() => false);
      if (have) { clearInterval(gearRestoreBikeWatch); gearRestoreBikeWatch = null; maybeOfferGearRestore(); }
    }, 5000);
  };
  m.addEventListener('click', (e) => {
    if (e.target.closest('[data-gr-pack]')) { queueOpenLink({ type: 'oem', pack }); toast(`Getting the ${esc(PACK_NAMES[pack] || 'OEM')} bikes. Your gear waits for them here.`, 'info', 6000); }
    if (e.target.closest('[data-gr-find]')) findBike();
    const gsCard = e.target.closest('.gs-card');
    if (gsCard && e.target.closest('[data-gs-apply]')) applyGameSettings(gsCard);
  });
  $('[data-gr-no]', m).addEventListener('click', () => {
    api.invoke('gearRestore:finish', 'dismissed').catch(() => {});
    m.close();
    toast('OK. CoreMX won\'t ask again on this PC.', 'info', 4000);
  });
  $('[data-gr-go]', m).addEventListener('click', async (e) => {
    waiting = true;
    const goBtn = e.target.closest('[data-gr-go]'); goBtn.disabled = true; goBtn.innerHTML = '<div class="spinner"></div>Waiting for gear…';
    const no = $('[data-gr-no]', m); no.textContent = 'Finish later'; no.replaceWith(no.cloneNode(true));
    $('[data-gr-no]', m).addEventListener('click', () => m.close());
    $('.modal-head h3', m).innerHTML = `${icon('rider')} Getting your gear`;
    const p = $('.sr-progress', m); p.hidden = false; p.innerHTML = '<div class="spinner"></div> Checking your gear…';
    const sync = () => api.invoke('gearRestore:sync');
    let results;
    try { results = await sync(); } catch (err) { if (!stop) { toast(esc(cleanErr(err)), 'err', 6000); m.close(); } return; }
    if (stop) return;
    // The bike: installed, its pack downloading, or a button to get it. When it arrives, sync again
    // so its livery installs (and gear that came with it counts).
    let hadBike = v.haveBike, bikeArrived = false;
    const extraRows = async () => {
      const have = await api.invoke('gearRestore:haveBike').catch(() => hadBike);
      if (have && !hadBike) bikeArrived = true;
      hadBike = have;
      const base = { key: 'bike', label: bikeTitle, rider: '' };
      if (have) return [{ ...base, cls: 'ok', text: 'Bike installed' }];
      const job = [...S.jobs.values()].find((j) => pack && j.packId === pack && !['done', 'error', 'cancelled'].includes(j.status));
      if (job) {
        const pct = job.total > 0 ? Math.round(Math.min(1, (job.received || 0) / job.total) * 100) : null;
        return [{ ...base, pending: true, pct, text: `Getting the ${PACK_NAMES[pack] || 'OEM'} bikes${pct == null ? '…' : ` ${pct}%`}` }];
      }
      return [{ ...base, need: 'bike', cls: 'warn', text: "You don't have this bike yet", button: bikeButton() }];
    };
    const rows = await runGearWait({
      list: $('.sr-list', m), progress: p, results, sync, stopped: () => stop, extraRows, bikeWaits: true,
      wantSync: () => { const was = bikeArrived; bikeArrived = false; return was; },
      skipLabel: 'Finish later', doneText: 'All set. Putting it on your rider…',
      onDownloads: () => { m.close(); go('downloads'); toast('Make the choice there. CoreMX asks about your gear again next time it starts.', 'info', 7000); },
    });
    if (!rows || stop) return;
    await equipRestoredGear(v, rows);
    waiting = false;
    m.close();
  });
}

// Puts the restored outfit on your rider (Rider tab, as unapplied changes for that bike). A slot
// whose item didn't install keeps what you have.
async function equipRestoredGear(v, rows) {
  const failed = new Set(rows.filter((r) => r.slot && r.cls !== 'ok' && !r.bikeItem).map((r) => r.slot));
  const changes = {};
  for (const e of v.equipped || []) {
    if (e.slot === 'tyreBase' || failed.has(e.slot)) continue;
    changes[e.slot] = e.slot === 'protection' && e.value === 'None' ? '' : e.value || '';
  }
  let target = v.profile;
  if (!target) { try { target = (await api.invoke('rider:profiles')).last; } catch {} }
  if (!target) {
    toast('Your gear is installed. Start MX Bikes once to make your rider; CoreMX then puts it on.', 'info', 9000);
    return;   // still offered: equipped next time, with everything already installed
  }
  const R = S.rider;
  R.profile = target; R.bike = v.bike; R.bikes = null; R.lo = null;
  R.drafts[`${target}|${v.bike}`] = changes; R.selectionDirty = true; R.saveState = 'Preview changes';
  await api.invoke('gearRestore:finish', 'equipped').catch(() => {});
  go('rider');
  const skipped = [...failed].length;
  toast(`Your gear is on your rider. Press <b>Apply</b> to put it in MX Bikes.${skipped ? ` ${skipped} item${skipped === 1 ? '' : 's'} couldn't be installed and kept what you had.` : ''}`, 'ok', 9000);
}
