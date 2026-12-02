// Objkt User Filter - content script
//
// Speed rules this file follows:
// - Hiding happens inside the MutationObserver callback, which runs after new content is
//   inserted but before the browser paints it, so blocked cards are never drawn.
// - Each new link costs one string check and one Set lookup. The card is only looked up
//   on a match, so the size of the filter list doesn't matter.
// - The stylesheet is static and tiny. Hidden cards carry an attribute; turning filtering
//   off flips one class on <html>.
// - Filter buttons are added later, in idle batches, so they never slow hiding down.

const CARD = 'o-card-list-item, app-token-card, .result-item, .token-card, article';
const HOLDER = 'o-holder-link, app-data-resolved';
const PROFILE_LINK = 'a[href^="/@"], a[href*="/users/"]';
const HOLDER_LINK = 'o-holder-link a[href^="/@"], o-holder-link a[href*="/users/"], '
  + 'app-data-resolved a[href^="/@"], app-data-resolved a[href*="/users/"]';
const FOLLOW_ROW = 'o-follower-followee-modal li';
// Zones to never touch: nav/header chrome, profile header/tabs, follower-followee UI
const EXCLUDED = 'nav, header, [role="tablist"], o-follower-followee, o-follower-followee-modal, '
  + 'o-profile-identity, o-hero-strip-background, app-tabs, app-user-hero, app-follower-followee, .composed-page-header';
const HIDDEN = 'data-ouf-hidden';
const DONE = 'data-ouf-done';
const OFF_CLASS = 'ouf-off';
const WALLET_IN_URL = /\/(?:h|v1)\/(tz[a-zA-Z0-9]+)\//;

const CSS = `
html:not(.${OFF_CLASS}) [${HIDDEN}]{display:none!important}
html.${OFF_CLASS} .ouf-x,html.${OFF_CLASS} .ouf-f{display:none!important}
.ouf-x{cursor:pointer;color:#666;font-size:11px;margin-left:2px;padding:2px 4px;border-radius:3px;display:inline-flex;align-items:center;line-height:1;vertical-align:middle;flex-shrink:0;white-space:nowrap}
.ouf-x:hover{color:#ff4444;background:rgba(255,68,68,0.15)}
o-card-list-item{contain-intrinsic-block-size:auto 420px}
[data-ouf-far]{content-visibility:hidden}
html.ouf-resolving .base-popover{opacity:0!important;pointer-events:none!important}
.ouf-f{cursor:pointer;color:#4DAA6E;background:rgba(77,170,110,0.12);border:none;border-radius:0.5rem;padding:0.3rem 0.7rem;font-size:12px;font-weight:500;flex-shrink:0}
`;

let blocked = new Set();      // lookup keys: stored ids plus wallet aliases
let pendingKeys = new Set();  // blocked on this page, not yet confirmed by storage
let avatars = {};
let usernames = {};
let storedList = [];
let selfIds = [];
let selfKeys = new Set();

// --- Ids ---

// Handles are compared case-insensitively; wallet addresses are case-sensitive.
function key(id) {
  return id.charCodeAt(0) === 64 ? id.toLowerCase() : id;
}

function cut(s) {
  let end = s.length;
  for (const ch of ['/', '?', '#']) {
    const i = s.indexOf(ch);
    if (i !== -1 && i < end) end = i;
  }
  return s.slice(0, end);
}

// "/@name..." or ".../users/tz..." -> "@name" / "tz..."
function idFromHref(h) {
  if (!h) return null;
  if (h.charCodeAt(0) === 47 && h.charCodeAt(1) === 64) {
    const name = cut(h.slice(2));
    return name ? '@' + name : null;
  }
  const i = h.indexOf('/users/');
  if (i === -1) return null;
  return cut(h.slice(i + 7)) || null;
}

// Bare profile links only: /@user or /users/tz... (no sub-paths like /@user/created)
function isBare(h) {
  if (h.charCodeAt(0) === 47 && h.charCodeAt(1) === 64) return !/[\/?#]/.test(h.slice(2));
  const i = h.indexOf('/users/');
  return i !== -1 && !/[\/?#]/.test(h.slice(i + 7));
}

function walletFromSrc(src) {
  const m = src && src.match(WALLET_IN_URL);
  return m ? m[1] : null;
}

// Collab cards show only display names ("manytle, P1"), with no profile links, so they
// are matched by the saved display names of filtered creators. Keys look like "n:manytle".
function nameKey(name) {
  return 'n:' + name.trim().toLowerCase();
}

function rebuildBlocked(list) {
  storedList = list;
  blocked = new Set(pendingKeys);
  for (const id of list) {
    blocked.add(key(id));
    const w = walletFromSrc(avatars[id]); // wallet alias from the saved avatar
    if (w) blocked.add(w);
    const n = usernames[id];
    if (n && n.trim()) blocked.add(nameKey(n));
  }
}

// --- Hiding ---

// Checked in this order on purpose: the grid cell (o-card-list-item) must win over any
// inner wrapper such as <article>, or the hidden card leaves an empty slot in the grid.
const CARD_ORDER = CARD.split(', ');

function knownCard(el) {
  for (const sel of CARD_ORDER) {
    const c = el.closest(sel);
    if (c) return c;
  }
  return null;
}

function cardOf(el) {
  const known = knownCard(el);
  if (known) return known;
  if (el.closest(EXCLUDED)) return null;
  // Fallback for unknown layouts: the ancestor that sits in a list of siblings
  let node = el.parentElement;
  for (let d = 0; node && node !== document.body && d < 8; d++) {
    const parent = node.parentElement;
    if (parent && parent.children.length > 2) return node;
    node = parent;
  }
  return null;
}

function checkLink(a) {
  const id = idFromHref(a.getAttribute('href'));
  if (!id) return;
  const k = key(id);
  if (!blocked.has(k) || selfKeys.has(k)) return;
  const card = cardOf(a);
  if (card && !card.hasAttribute(HIDDEN)) card.setAttribute(HIDDEN, k);
}

// Collab attribution: <o-holder-link> with a button listing names, no profile link
function collabButton(holder) {
  if (holder.querySelector('a[href]')) return null;
  return holder.querySelector('button');
}

function collabNames(btn) {
  return btn.textContent.split(',').map(n => n.trim()).filter(Boolean);
}

function checkCollab(holder) {
  const btn = collabButton(holder);
  if (!btn) return;
  for (const n of collabNames(btn)) {
    const k = nameKey(n);
    if (!blocked.has(k) || selfKeys.has(k)) continue;
    const card = knownCard(holder);
    if (card && !card.hasAttribute(HIDDEN)) card.setAttribute(HIDDEN, k);
    return;
  }
}

function scan(node) {
  if (node.tagName === 'A') { checkLink(node); return; }
  const parent = node.parentElement;
  if (parent && parent.tagName === 'O-HOLDER-LINK') checkCollab(parent);
  if (!node.firstElementChild) return;
  const links = node.getElementsByTagName('a');
  for (let i = 0; i < links.length; i++) checkLink(links[i]);
  if (node.tagName === 'O-HOLDER-LINK') checkCollab(node);
  const holders = node.getElementsByTagName('o-holder-link');
  for (let i = 0; i < holders.length; i++) checkCollab(holders[i]);
}

function hideEverywhere() {
  scan(document.documentElement);
}

// Re-check one card from scratch (its link changed, or a creator was unblocked)
function recheckCard(card) {
  card.removeAttribute(HIDDEN);
  scan(card);
}

function recheckHidden(stillBlocked) {
  for (const c of document.querySelectorAll(`[${HIDDEN}]`)) {
    if (!stillBlocked(c.getAttribute(HIDDEN))) recheckCard(c);
  }
}

// --- Filter buttons (idle batches) ---
// Creator lines are collected as they appear and get their buttons in one idle batch.
// Only new lines are looked at; the whole page is only walked at startup and after an
// unblock.

let pendingHolders = new Set();
let pendingRows = [];
let fullPass = false;
let batchScheduled = false;

function scheduleBatch() {
  if (batchScheduled) return;
  batchScheduled = true;
  if (window.requestIdleCallback) requestIdleCallback(runButtonBatch, { timeout: 200 });
  else setTimeout(runButtonBatch, 50);
}

function queueEverything() {
  fullPass = true;
  scheduleBatch();
}

// Find the creator lines and follower rows that an added node brings in or sits inside
function collectFor(n) {
  const tag = n.tagName;
  if (tag === 'O-HOLDER-LINK' || tag === 'APP-DATA-RESOLVED') {
    pendingHolders.add(n);
  } else {
    const hs = n.getElementsByTagName('o-holder-link');
    const ds = n.getElementsByTagName('app-data-resolved');
    if (hs.length || ds.length) {
      for (let i = 0; i < hs.length; i++) pendingHolders.add(hs[i]);
      for (let i = 0; i < ds.length; i++) pendingHolders.add(ds[i]);
    } else {
      const h = n.closest(HOLDER);
      if (h) pendingHolders.add(h);
    }
  }
  if (tag === 'LI' ? n.matches(FOLLOW_ROW) : false) pendingRows.push(n);
  else if (n.firstElementChild) for (const li of n.querySelectorAll(FOLLOW_ROW)) pendingRows.push(li);
  if (pendingHolders.size || pendingRows.length) scheduleBatch();
}

function runButtonBatch() {
  batchScheduled = false;
  let holders = pendingHolders;
  let rows = pendingRows;
  pendingHolders = new Set();
  pendingRows = [];
  if (fullPass) {
    fullPass = false;
    holders = document.querySelectorAll(HOLDER);
    rows = document.querySelectorAll(FOLLOW_ROW);
  }
  for (const h of holders) if (h.isConnected) addHolderButton(h);
  for (const r of rows) if (r.isConnected) addRowButton(r);
  maybeDetectSelf();
}

function makeX(id, title) {
  const x = document.createElement('span');
  x.className = 'ouf-x';
  x.title = title;
  x.textContent = '✕';
  x.dataset.id = id;
  return x;
}

function addHolderButton(holder) {
  if (holder.hasAttribute(DONE)) return;
  const host = holder.parentElement;
  if (!host) return;
  let x;
  const a = holder.querySelector(PROFILE_LINK);
  if (a) {
    const href = a.getAttribute('href');
    const id = idFromHref(href);
    if (!id || !isBare(href)) { holder.setAttribute(DONE, ''); return; }
    const k = key(id);
    if (blocked.has(k) || selfKeys.has(k)) return; // left unmarked, rechecked if that changes
    x = makeX(id, 'Filter this creator');
  } else {
    // Collab line: a button with the names, no profile link
    if (!holder.querySelector('button')) return; // not rendered yet, queued again when it is
    x = makeX('', 'Filter these creators');
    x.dataset.collab = '1';
  }
  holder.setAttribute(DONE, '');
  if (holder.closest(EXCLUDED)) return;
  // The holder clips its overflow, so the button goes beside it, not inside it
  if (host.querySelector(':scope > .ouf-x')) return;
  host.appendChild(x);
}

function addRowButton(row) {
  if (row.hasAttribute(DONE)) return;
  row.setAttribute(DONE, '');
  const a = row.querySelector(PROFILE_LINK);
  const id = a && idFromHref(a.getAttribute('href'));
  if (!id || selfKeys.has(key(id))) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ouf-f';
  btn.title = 'Filter this creator';
  btn.textContent = 'Filter';
  btn.dataset.id = id;
  row.appendChild(btn);
}

// --- Skipping off-screen cards ---
// objkt never removes cards during infinite scroll, so the page keeps growing (about
// 37,000 elements after 17 loads). Cards well outside the visible area get
// content-visibility:hidden, so the browser skips them completely until you scroll near
// them again. Hovering and other changes then only cost as much as the cards around you.

const FAR = 'data-ouf-far';
const farObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) e.target.removeAttribute(FAR);
    else e.target.setAttribute(FAR, '');
  }
}, { rootMargin: '150% 0px' });

function watchCards(n) {
  if (n.tagName === 'O-CARD-LIST-ITEM') { farObserver.observe(n); return; }
  if (!n.firstElementChild) return;
  const cards = n.getElementsByTagName('o-card-list-item');
  for (let i = 0; i < cards.length; i++) farObserver.observe(cards[i]);
}

function removeButtonsFor(k) {
  for (const b of document.querySelectorAll('.ouf-x, .ouf-f')) {
    if (b.dataset.id && key(b.dataset.id) === k) b.remove();
  }
}

// --- Blocking ---

function blockNow(id, username, avatarUrl) {
  const k = key(id);
  const wallet = walletFromSrc(avatarUrl);
  for (const x of [k, wallet]) {
    if (!x) continue;
    blocked.add(x);
    pendingKeys.add(x);
  }
  hideEverywhere();   // every visible card by this creator, right away
  removeButtonsFor(k);
  save(id, username, avatarUrl, [k, wallet]);
}

// Saves run one after another, so quick clicks can't overwrite each other
let saveChain = Promise.resolve();

function save(id, username, avatarUrl, keys) {
  saveChain = saveChain.then(() => new Promise((resolve) => {
    chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (r) => {
      if (chrome.runtime.lastError) { resolve(); return; }
      const bl = r.blacklist || [];
      if (bl.includes(id)) { resolve(); return; }
      const un = r.usernames || {};
      const av = r.avatars || {};
      bl.push(id);
      if (username) un[id] = username;
      if (avatarUrl) av[id] = avatarUrl;
      chrome.storage.local.set({ blacklist: bl, usernames: un, avatars: av }, () => {
        for (const x of keys) if (x) pendingKeys.delete(x);
        resolve();
      });
    });
  }));
}

document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t.classList || !(t.classList.contains('ouf-x') || t.classList.contains('ouf-f'))) return;
  e.preventDefault();
  e.stopPropagation();
  const id = t.dataset.id;
  if (t.dataset.collab) {
    blockCollab(t);
  } else if (t.classList.contains('ouf-x')) {
    let a = null;
    for (const l of t.parentElement.querySelectorAll(HOLDER_LINK)) {
      if (idFromHref(l.getAttribute('href')) === id) { a = l; break; }
    }
    const holder = a ? a.closest(HOLDER) : t.parentElement;
    const nameEl = a && (a.querySelector('span.truncate') || a.querySelector('b') || a.querySelector('span'));
    const username = nameEl ? nameEl.textContent.trim() : (a ? a.textContent.trim() : '');
    const img = holder.querySelector('img[src*="/h/tz"]');
    blockNow(id, username, img && img.getAttribute('src'));
  } else {
    const row = t.closest('li');
    const nameEl = row.querySelector('a.font-medium') || row.querySelector('a');
    const img = row.querySelector('img[src*="/h/tz"]');
    const username = nameEl ? nameEl.textContent.trim() : '';
    row.remove();
    blockNow(id, username, img && img.getAttribute('src'));
  }
}, true);

// Collab ✕: hide the card right away by its names, then open objkt's own creator list
// for that card (invisibly) to read the creators' profile links, and filter each one.
function blockCollab(x) {
  const holder = x.parentElement.querySelector('o-holder-link');
  const btn = holder && collabButton(holder);
  x.remove();
  if (!btn) return;
  const names = collabNames(btn).map(nameKey);
  for (const k of names) {
    blocked.add(k);
    pendingKeys.add(k);
  }
  hideEverywhere();
  resolveCollab(btn).then((entries) => {
    if (!entries.length) {
      console.warn('[ObjktFilter] Could not read the creators of this collab; hidden for this session only');
      return;
    }
    for (const e of entries) blockNow(e.id, e.name, e.avatar);
    // Once saved, the stored names take over from these temporary ones
    saveChain.then(() => { for (const k of names) pendingKeys.delete(k); });
  });
}

function resolveCollab(btn) {
  return new Promise((resolve) => {
    const pop = btn.parentElement && btn.parentElement.querySelector('[popover]');
    if (!pop) { resolve([]); return; }
    const read = () => {
      const byId = new Map();
      for (const a of pop.querySelectorAll(PROFILE_LINK)) {
        const id = idFromHref(a.getAttribute('href'));
        if (!id || !isBare(a.getAttribute('href'))) continue;
        const nameEl = a.querySelector('span.truncate') || a.querySelector('span');
        const name = (nameEl ? nameEl.textContent : a.textContent).trim();
        const row = a.closest('li') || a.parentElement;
        const img = row && row.querySelector('img[src*="/h/tz"]');
        const e = byId.get(id) || { id, name: '', avatar: null };
        if (!e.name && name) e.name = name;
        if (!e.avatar && img) e.avatar = img.getAttribute('src');
        byId.set(id, e);
      }
      return byId.size ? [...byId.values()] : null;
    };
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      obs.disconnect();
      clearTimeout(timer);
      try { if (pop.matches(':popover-open')) pop.hidePopover(); } catch (e) {}
      document.documentElement.classList.remove('ouf-resolving');
      resolve(r || []);
    };
    const obs = new MutationObserver(() => { const r = read(); if (r) finish(r); });
    obs.observe(pop, { childList: true, subtree: true });
    const timer = setTimeout(() => finish(read()), 4000);
    document.documentElement.classList.add('ouf-resolving');
    btn.click();
    const r = read();
    if (r) finish(r);
  });
}

// --- Self-detection (a few tries per page, then it stops) ---

let selfTries = 0;
let selfUrl = location.href;
let lastSelfTry = 0;

function setSelf(ids) {
  selfIds = ids;
  selfKeys = new Set(ids.map(key));
}

function hasSelfHandle() {
  return selfIds.some(id => id.charCodeAt(0) === 64);
}

function maybeDetectSelf() {
  if (location.href !== selfUrl) { selfUrl = location.href; selfTries = 0; }
  if (selfTries >= 10) return;
  const now = Date.now();
  if (now - lastSelfTry < 1000) return;
  lastSelfTry = now;
  selfTries++;

  const before = selfIds.join(' ');
  let wallet = null;
  for (const img of document.querySelectorAll('o-header img[src*="objkt"], o-button img[src*="objkt"], app-header img[src*="objkt"]')) {
    wallet = walletFromSrc(img.getAttribute('src'));
    if (wallet) break;
  }
  if (wallet && !selfIds.includes(wallet)) setSelf([wallet]); // first detection, or a different account

  if (!hasSelfHandle()) {
    const edit = document.querySelector('a[href^="/@"][href$="/edit"]');
    const m = edit && edit.getAttribute('href').match(/^\/@([^\/]+)\/edit/);
    if (m) setSelf([...selfIds, '@' + m[1]]);
  }

  if (wallet && !hasSelfHandle()) {
    const img = document.querySelector(`o-holder-link img[src*="/${wallet}/"]`);
    const a = img && img.closest('o-holder-link').querySelector('a[href^="/@"]');
    if (a && isBare(a.getAttribute('href'))) setSelf([...selfIds, '@' + a.getAttribute('href').slice(2)]);
  }

  if (hasSelfHandle()) selfTries = 10; // found: no more tries on this page
  if (selfIds.join(' ') !== before) {
    chrome.storage.local.set({ selfIds });
    recheckHidden(k => !selfKeys.has(k));
    for (const k of selfKeys) removeButtonsFor(k);
  }
}

// --- Right-click menu support ---
// Resolves the creator of the card under the cursor and hands it to background.js ahead
// of time (the context menu itself can't see the clicked element).

document.addEventListener('contextmenu', (e) => {
  const card = e.target.closest ? cardOf(e.target) : null;
  const a = (card && card.querySelector(HOLDER_LINK)) || e.target.closest?.(PROFILE_LINK);
  const id = a && !a.closest(EXCLUDED) ? idFromHref(a.getAttribute('href')) : null;
  let data = null;
  if (id) {
    const nameEl = a.querySelector('span.truncate') || a.querySelector('b') || a.querySelector('span');
    const img = (a.closest(HOLDER) || a).querySelector('img[src*="/h/tz"]');
    data = {
      creatorId: id,
      username: nameEl ? nameEl.textContent.trim() : a.textContent.trim(),
      avatarUrl: img ? img.getAttribute('src') : null
    };
  }
  chrome.runtime.sendMessage({ action: 'setContextCreator', data }).catch(() => {});
}, true);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === 'creatorFiltered' && msg.creatorId) {
    const k = key(msg.creatorId);
    blocked.add(k);
    hideEverywhere();
    removeButtonsFor(k);
  }
});

// --- Watching the page ---

const observer = new MutationObserver((records) => {
  for (const r of records) {
    if (r.type === 'childList') {
      const added = r.addedNodes;
      for (let i = 0; i < added.length; i++) {
        const n = added[i];
        if (n.nodeType !== 1) continue;
        const cls = n.className;
        if (cls === 'ouf-x' || cls === 'ouf-f') continue;
        scan(n);
        collectFor(n);
        watchCards(n);
      }
    } else {
      // A link's address changed. Only act if it now points to a different creator
      // (the card may have been reused for another token).
      const a = r.target;
      if (a.tagName !== 'A') continue;
      const id = idFromHref(a.getAttribute('href'));
      const oldId = idFromHref(r.oldValue);
      if (id === oldId) continue;
      const card = knownCard(a);
      if (card) recheckCard(card); else checkLink(a);
      const holder = a.closest(HOLDER);
      if (holder) {
        holder.removeAttribute(DONE);
        const old = holder.parentElement && holder.parentElement.querySelector(':scope > .ouf-x');
        if (old) old.remove();
        pendingHolders.add(holder);
        scheduleBatch();
      }
    }
  }
});

// --- Settings changes (popup, context menu, other tabs) ---

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.avatars) avatars = changes.avatars.newValue || {};
  if (changes.usernames) usernames = changes.usernames.newValue || {};
  if (changes.blacklist || changes.usernames || changes.avatars) {
    const before = blocked;
    rebuildBlocked(changes.blacklist ? (changes.blacklist.newValue || []) : storedList);
    let removed = false;
    for (const k of before) if (!blocked.has(k)) { removed = true; break; }
    if (removed) {
      recheckHidden(k => blocked.has(k));
      for (const h of document.querySelectorAll('o-holder-link[' + DONE + ']')) h.removeAttribute(DONE);
      queueEverything(); // unblocked creators get their buttons back
    }
    hideEverywhere();
  }
  if (changes.filteringEnabled) {
    document.documentElement.classList.toggle(OFF_CLASS, changes.filteringEnabled.newValue === false);
  }
});

// --- Start (document_start) ---

function start(r) {
  avatars = r.avatars || {};
  usernames = r.usernames || {};
  rebuildBlocked(r.blacklist || []);
  setSelf(r.selfIds || []);
  const root = document.documentElement;
  root.classList.toggle(OFF_CLASS, r.filteringEnabled === false);
  const style = document.createElement('style');
  style.textContent = CSS;
  (document.head || root).appendChild(style);
  hideEverywhere();
  watchCards(root);
  observer.observe(root, {
    childList: true, subtree: true,
    attributes: true, attributeFilter: ['href'], attributeOldValue: true
  });
  queueEverything();
}

chrome.storage.local.get(['blacklist', 'avatars', 'usernames', 'filteringEnabled', 'selfIds'], (r) => {
  if (chrome.runtime.lastError) {
    console.error('[ObjktFilter] Storage read error:', chrome.runtime.lastError.message);
    return;
  }
  if (document.documentElement) { start(r); return; }
  const wait = new MutationObserver(() => {
    if (document.documentElement) { wait.disconnect(); start(r); }
  });
  wait.observe(document, { childList: true });
});
