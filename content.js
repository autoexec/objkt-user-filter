// Objkt User Filter - content script
//
// Hiding is done by a generated stylesheet: one rule per filtered creator using :has(),
// so the browser hides their cards the moment they render. No page scanning is needed
// for that. JavaScript only adds the filter buttons, and only on newly added elements.

let blacklist = new Set();
let filteringEnabled = true;
let selfIds = [];

const STYLE_ID = 'objkt-filter-style';
const CARD_SELECTORS = ['o-card-list-item', 'app-token-card', '.result-item', '.token-card'];
const HOLDER_SELECTOR = 'o-holder-link, app-data-resolved';
const CREATOR_LINK = 'a[href^="/@"], a[href*="/users/"]';
const HOLDER_CREATOR_LINK = 'o-holder-link a[href^="/@"], o-holder-link a[href*="/users/"], '
  + 'app-data-resolved a[href^="/@"], app-data-resolved a[href*="/users/"]';

// Zones to never touch: nav/header chrome, profile header/tabs, follower-followee UI
const EXCLUDED_ZONES = 'nav, header, [role="tablist"], o-follower-followee, o-follower-followee-modal, '
  + 'o-profile-identity, o-hero-strip-background, app-tabs, app-user-hero, app-follower-followee, .composed-page-header';

// --- Helpers ---

function extractCreatorId(href) {
  if (!href) return null;
  const usersMatch = href.match(/\/users\/([^\/\?]+)/);
  if (usersMatch) return usersMatch[1];
  const handleMatch = href.match(/\/@([^\/\?]+)/);
  if (handleMatch) return `@${handleMatch[1]}`;
  return null;
}

// Bare profile links only: /@user or /users/tz... (no sub-paths like /@user/created)
function isBareProfileHref(href) {
  if (href.startsWith('/@')) return !href.slice(2).includes('/');
  const i = href.indexOf('/users/');
  if (i !== -1) return !href.slice(i + 7).includes('/');
  return false;
}

function isSelf(id) {
  return selfIds.includes(id);
}

function cssString(value) {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

// Walk up to a grid/list child (fallback for layouts not covered by CARD_SELECTORS)
function findCardContainer(el) {
  const known = el.closest(CARD_SELECTORS.join(', ') + ', article');
  if (known) return known;
  let node = el.parentElement;
  for (let depth = 0; node && node !== document.body && depth < 8; depth++) {
    const parent = node.parentElement;
    if (parent && parent.children.length > 2) return node;
    node = parent;
  }
  return null;
}

// --- Stylesheet (hiding + button styles) ---

function linkSelectorsFor(id) {
  if (id.startsWith('@')) {
    const path = '/@' + id.slice(1);
    return [`a[href=${cssString(path)}]`, `a[href^=${cssString(path + '/')}]`, `a[href^=${cssString(path + '?')}]`];
  }
  const path = '/users/' + id;
  return [`a[href$=${cssString(path)}]`, `a[href*=${cssString(path + '/')}]`, `a[href*=${cssString(path + '?')}]`];
}

const BASE_CSS = `
.objkt-filter-block-btn{cursor:pointer;color:#666;font-size:11px;margin-left:2px;padding:2px 4px;border-radius:3px;display:inline-flex;align-items:center;line-height:1;vertical-align:middle;flex-shrink:0;white-space:nowrap}
.objkt-filter-block-btn:hover{color:#ff4444;background:rgba(255,68,68,0.15)}
.objkt-filter-filter-btn{cursor:pointer;color:#4DAA6E;background:rgba(77,170,110,0.12);border:none;border-radius:0.5rem;padding:0.3rem 0.7rem;font-size:12px;font-weight:500;flex-shrink:0}
`;

function buildHideCss() {
  if (!filteringEnabled) return '';
  const ids = [...blacklist].filter(id => !isSelf(id));
  if (ids.length === 0) return '';
  const links = ids.flatMap(linkSelectorsFor).join(', ');
  const cards = CARD_SELECTORS.map(card => `${card}:has(${links})`).join(',\n');
  return `${cards},\n[data-objkt-filtered]{display:none !important}\n`;
}

function getStyleEl() {
  let el = document.getElementById(STYLE_ID);
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(el);
  }
  return el;
}

function applyStyles() {
  if (!document.documentElement) return; // init applies it once the root element exists
  getStyleEl().textContent = BASE_CSS + buildHideCss();
}

// --- JS fallback hiding (cards the stylesheet can't target) ---

function fallbackHide(root) {
  if (!filteringEnabled || blacklist.size === 0) return;
  for (const link of root.querySelectorAll(CREATOR_LINK)) {
    const id = extractCreatorId(link.getAttribute('href'));
    if (!id || !blacklist.has(id) || isSelf(id)) continue;
    if (link.closest(EXCLUDED_ZONES)) continue;
    const card = findCardContainer(link);
    if (card) card.setAttribute('data-objkt-filtered', '');
  }
}

function clearFallback() {
  for (const el of document.querySelectorAll('[data-objkt-filtered]')) {
    el.removeAttribute('data-objkt-filtered');
  }
}

// --- Filter buttons ---

function injectCardButtons(root) {
  for (const link of root.querySelectorAll(HOLDER_CREATOR_LINK)) {
    if (link.hasAttribute('data-objkt-btn')) continue;
    link.setAttribute('data-objkt-btn', '');

    const href = link.getAttribute('href');
    if (!isBareProfileHref(href)) continue;
    const id = extractCreatorId(href);
    if (!id || isSelf(id) || blacklist.has(id)) continue;
    if (link.closest(EXCLUDED_ZONES)) continue;

    // The holder wrapper clips overflow, so the button goes next to it, not inside it
    const holder = link.closest(HOLDER_SELECTOR);
    const host = holder.parentElement || holder;
    if (host.querySelector(':scope > .objkt-filter-block-btn')) continue;

    const btn = document.createElement('span');
    btn.className = 'objkt-filter-block-btn';
    btn.title = 'Filter this creator';
    btn.textContent = '✕';
    btn.dataset.creator = id;
    host.appendChild(btn);
  }
}

function injectPopoverButtons(root) {
  const rows = root.matches?.('o-follower-followee-modal li')
    ? [root]
    : root.querySelectorAll('o-follower-followee-modal li');
  for (const row of rows) {
    if (row.hasAttribute('data-filter-injected')) continue;
    row.setAttribute('data-filter-injected', '');

    const link = row.querySelector(CREATOR_LINK);
    if (!link) continue;
    const id = extractCreatorId(link.getAttribute('href'));
    if (!id || isSelf(id)) continue;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'objkt-filter-filter-btn';
    btn.title = 'Filter this creator';
    btn.textContent = 'Filter';
    btn.dataset.creator = id;
    row.appendChild(btn);
  }
}

function addToBlacklist(id, username, avatarUrl, done) {
  chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
    if (chrome.runtime.lastError) {
      console.error('[ObjktFilter] Storage error:', chrome.runtime.lastError.message);
      return;
    }
    const bl = result.blacklist || [];
    const un = result.usernames || {};
    const av = result.avatars || {};
    if (bl.includes(id)) return;
    bl.push(id);
    if (username) un[id] = username;
    if (avatarUrl) av[id] = avatarUrl;
    chrome.storage.local.set({ blacklist: bl, usernames: un, avatars: av }, () => {
      if (chrome.runtime.lastError) {
        console.error('[ObjktFilter] Write error:', chrome.runtime.lastError.message);
        return;
      }
      // storage.onChanged rebuilds the stylesheet; apply locally right away too
      blacklist.add(id);
      applyStyles();
      if (done) done();
    });
  });
}

// One click listener for every button
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('.objkt-filter-block-btn, .objkt-filter-filter-btn');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const id = btn.dataset.creator;

  if (btn.classList.contains('objkt-filter-block-btn')) {
    const link = btn.parentElement.querySelector(HOLDER_CREATOR_LINK);
    const card = findCardContainer(btn);
    const nameEl = link && (link.querySelector('span.truncate') || link.querySelector('b') || link.querySelector('span'));
    const username = nameEl ? nameEl.textContent.trim() : (link ? link.textContent.trim() : '');
    const avatarImg = (card || btn.parentElement).querySelector('img[src*="/h/tz"]');
    addToBlacklist(id, username, avatarImg ? avatarImg.getAttribute('src') : null, () => {
      if (card) card.setAttribute('data-objkt-filtered', '');
    });
  } else {
    const row = btn.closest('li');
    const nameEl = row.querySelector('a.font-medium') || row.querySelector(CREATOR_LINK);
    const avatarImg = row.querySelector('img[src*="/h/tz"]');
    addToBlacklist(id, nameEl ? nameEl.textContent.trim() : '', avatarImg ? avatarImg.getAttribute('src') : null, () => {
      row.remove();
    });
  }
}, true);

// --- Self-detection (logged-in user) ---

function hasSelfHandle() {
  return selfIds.some(id => id.startsWith('@'));
}

function addSelf(id) {
  if (selfIds.includes(id)) return false;
  selfIds.push(id);
  console.log('[ObjktFilter] Detected self:', id);
  return true;
}

function detectSelf() {
  if (hasSelfHandle()) return;
  let changed = false;

  let wallet = selfIds.find(id => id.startsWith('tz')) || null;
  if (!wallet) {
    for (const img of document.querySelectorAll('o-header img[src*="objkt"], o-button img[src*="objkt"], app-header img[src*="objkt"]')) {
      const m = img.getAttribute('src').match(/\/(?:h|v1)\/(tz[a-zA-Z0-9]+)\//);
      if (m) { wallet = m[1]; changed = addSelf(wallet) || changed; break; }
    }
  }

  const editLink = document.querySelector('a[href*="/edit"]');
  const editMatch = editLink && editLink.getAttribute('href').match(/\/@([^\/]+)\/edit/);
  if (editMatch) changed = addSelf(`@${editMatch[1]}`) || changed;

  if (!hasSelfHandle()) {
    const el = document.querySelector('o-profile-identity span[title^="@"]') || document.querySelector('.composed-page-header .domain');
    const handle = el && (el.getAttribute('title') || el.textContent).trim();
    if (handle && handle.startsWith('@')) changed = addSelf(handle) || changed;
  }

  if (wallet && !hasSelfHandle()) {
    for (const img of document.querySelectorAll(`img[src*=${cssString(wallet)}]`)) {
      const card = img.closest('o-holder-link, o-holder-card, app-data-resolved, app-user-avatar');
      const link = card && card.querySelector('a[href^="/@"]');
      if (link && isBareProfileHref(link.getAttribute('href'))) {
        changed = addSelf(`@${link.getAttribute('href').slice(2)}`) || changed;
        break;
      }
    }
  }

  if (changed) {
    chrome.storage.local.set({ selfIds });
    applyStyles();
  }
}

// --- Right-click context menu support ---
// Resolves the creator for the whole card under the cursor and hands it to background.js
// ahead of time (it can't see the clicked element itself).

document.addEventListener('contextmenu', (e) => {
  const card = findCardContainer(e.target);
  const holderLink = card ? card.querySelector('o-holder-link a[href^="/@"], o-holder-link a[href*="/users/"]') : null;
  const link = holderLink || e.target.closest?.(CREATOR_LINK);
  const id = link && !link.closest(EXCLUDED_ZONES) ? extractCreatorId(link.getAttribute('href')) : null;
  if (!id) {
    chrome.runtime.sendMessage({ action: 'setContextCreator', data: null }).catch(() => {});
    return;
  }
  const nameEl = link.querySelector('span.truncate') || link.querySelector('b') || link.querySelector('span');
  const username = nameEl ? nameEl.textContent.trim() : link.textContent.trim();
  const avatarImg = (card || link).querySelector('img[src*="/h/tz"]');
  chrome.runtime.sendMessage({
    action: 'setContextCreator',
    data: { creatorId: id, username, avatarUrl: avatarImg ? avatarImg.getAttribute('src') : null }
  }).catch(() => {});
}, true);

// --- Processing new content ---
// Added nodes are collected and handled in one batch at most every 100 ms. Unlike a
// debounce, constant page activity can't keep postponing it.

let pending = [];
let scheduled = false;
const MAX_PENDING = 200;

function processRoot(root) {
  // querySelectorAll skips the root itself, so start one level up when the added node
  // is a link or holder wrapper
  if (root.matches(CREATOR_LINK) || root.matches(HOLDER_SELECTOR)) root = root.parentElement || root;
  fallbackHide(root);
  if (filteringEnabled) {
    injectCardButtons(root);
    injectPopoverButtons(root);
  }
}

function flush() {
  scheduled = false;
  if (!document.body) return;
  const roots = pending.length > MAX_PENDING ? [document.body] : pending.filter(n => n.isConnected);
  pending = [];
  if (!hasSelfHandle()) detectSelf();
  for (const root of roots) processRoot(root);
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(flush, 100);
}

const observer = new MutationObserver((mutations) => {
  for (const m of mutations) {
    for (const node of m.addedNodes) {
      if (node.nodeType === 1 && !node.classList.contains('objkt-filter-block-btn') && !node.classList.contains('objkt-filter-filter-btn')) {
        if (pending.length <= MAX_PENDING) pending.push(node);
      }
    }
  }
  if (pending.length) schedule();
});

// --- Storage sync ---

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.blacklist) {
    blacklist = new Set(changes.blacklist.newValue || []);
    clearFallback();
    if (document.body) fallbackHide(document.body);
  }
  if (changes.filteringEnabled) {
    filteringEnabled = changes.filteringEnabled.newValue !== false;
    if (!filteringEnabled) clearFallback();
    else if (document.body) processRoot(document.body);
  }
  if (changes.blacklist || changes.filteringEnabled) applyStyles();
});

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'creatorFiltered' && !blacklist.has(message.creatorId)) {
    blacklist.add(message.creatorId);
    applyStyles();
  }
});

// --- Init (runs at document_start) ---

chrome.storage.local.get(['blacklist', 'filteringEnabled', 'selfIds'], (result) => {
  if (chrome.runtime.lastError) {
    console.error('[ObjktFilter] Storage read error:', chrome.runtime.lastError.message);
    return;
  }
  blacklist = new Set(result.blacklist || []);
  filteringEnabled = result.filteringEnabled !== false;
  selfIds = result.selfIds || [];
  applyStyles();
});

function attach() {
  applyStyles();
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
if (document.documentElement) {
  attach();
} else {
  const rootWatcher = new MutationObserver(() => {
    if (document.documentElement) { rootWatcher.disconnect(); attach(); }
  });
  rootWatcher.observe(document, { childList: true });
}

function start() {
  detectSelf();
  processRoot(document.body);
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
