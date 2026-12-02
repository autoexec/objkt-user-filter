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
.ouf-f{cursor:pointer;color:#4DAA6E;background:rgba(77,170,110,0.12);border:none;border-radius:0.5rem;padding:0.3rem 0.7rem;font-size:12px;font-weight:500;flex-shrink:0}
`;

let blocked = new Set();      // lookup keys: stored ids plus wallet aliases
let pendingKeys = new Set();  // blocked on this page, not yet confirmed by storage
let avatars = {};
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

function rebuildBlocked(list) {
  blocked = new Set(pendingKeys);
  for (const id of list) {
    blocked.add(key(id));
    const w = walletFromSrc(avatars[id]); // wallet alias from the saved avatar
    if (w) blocked.add(w);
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

function scan(node) {
  if (node.tagName === 'A') { checkLink(node); return; }
  if (!node.firstElementChild) return;
  const links = node.getElementsByTagName('a');
  for (let i = 0; i < links.length; i++) checkLink(links[i]);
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

let pendingRoots = [];
let batchScheduled = false;

function queueButtons(node) {
  if (pendingRoots.length < 300) pendingRoots.push(node);
  if (!batchScheduled) {
    batchScheduled = true;
    if (window.requestIdleCallback) requestIdleCallback(runButtonBatch, { timeout: 200 });
    else setTimeout(runButtonBatch, 50);
  }
}

function runButtonBatch() {
  batchScheduled = false;
  const roots = pendingRoots.length >= 300 ? [document.documentElement] : pendingRoots;
  pendingRoots = [];
  for (const root of roots) {
    if (!root.isConnected) continue;
    addCardButtons(root);
    addRowButtons(root);
  }
  maybeDetectSelf();
}

function addCardButtons(root) {
  let scope = root;
  if (scope.tagName === 'A' || scope.matches(HOLDER)) scope = scope.parentElement || scope;
  for (const a of scope.querySelectorAll(HOLDER_LINK)) {
    if (a.hasAttribute(DONE)) continue;
    const href = a.getAttribute('href');
    const id = idFromHref(href);
    if (!id || !isBare(href)) { a.setAttribute(DONE, ''); continue; }
    const k = key(id);
    if (blocked.has(k) || selfKeys.has(k)) continue; // left unmarked, rechecked if that changes
    a.setAttribute(DONE, '');
    if (a.closest(EXCLUDED)) continue;
    // The holder clips its overflow, so the button goes beside it, not inside it
    const holder = a.closest(HOLDER);
    const host = holder.parentElement || holder;
    if (host.querySelector(':scope > .ouf-x')) continue;
    const btn = document.createElement('span');
    btn.className = 'ouf-x';
    btn.title = 'Filter this creator';
    btn.textContent = '✕';
    btn.dataset.id = id;
    host.appendChild(btn);
  }
}

function addRowButtons(root) {
  const rows = root.matches(FOLLOW_ROW) ? [root] : root.querySelectorAll(FOLLOW_ROW);
  for (const row of rows) {
    if (row.hasAttribute(DONE)) continue;
    row.setAttribute(DONE, '');
    const a = row.querySelector(PROFILE_LINK);
    const id = a && idFromHref(a.getAttribute('href'));
    if (!id || selfKeys.has(key(id))) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ouf-f';
    btn.title = 'Filter this creator';
    btn.textContent = 'Filter';
    btn.dataset.id = id;
    row.appendChild(btn);
  }
}

function removeButtonsFor(k) {
  for (const b of document.querySelectorAll('.ouf-x, .ouf-f')) {
    if (key(b.dataset.id) === k) b.remove();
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
  if (t.classList.contains('ouf-x')) {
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
        queueButtons(n);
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
      a.removeAttribute(DONE);
      queueButtons(a);
    }
  }
});

// --- Settings changes (popup, context menu, other tabs) ---

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.avatars) avatars = changes.avatars.newValue || {};
  if (changes.blacklist) {
    const before = blocked;
    rebuildBlocked(changes.blacklist.newValue || []);
    let removed = false;
    for (const k of before) if (!blocked.has(k)) { removed = true; break; }
    if (removed) {
      recheckHidden(k => blocked.has(k));
      queueButtons(document.documentElement); // unblocked creators get their buttons back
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
  rebuildBlocked(r.blacklist || []);
  setSelf(r.selfIds || []);
  const root = document.documentElement;
  root.classList.toggle(OFF_CLASS, r.filteringEnabled === false);
  const style = document.createElement('style');
  style.textContent = CSS;
  (document.head || root).appendChild(style);
  hideEverywhere();
  observer.observe(root, {
    childList: true, subtree: true,
    attributes: true, attributeFilter: ['href'], attributeOldValue: true
  });
  queueButtons(root);
}

chrome.storage.local.get(['blacklist', 'avatars', 'filteringEnabled', 'selfIds'], (r) => {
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
