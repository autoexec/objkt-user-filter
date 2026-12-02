let blacklist = new Set();
let filteringEnabled = true;
let selfIds = []; // logged-in user's creator IDs (wallet + @handle)

// --- Self-detection (logged-in user) ---

function detectSelf() {
  // If we already have an @handle, we're done
  if (selfIds.some(id => id.startsWith('@'))) {
    return;
  }

  // STEP 1: Extract wallet from navbar avatar image
  let selfWallet = selfIds.find(id => id.startsWith('tz')) || null;

  if (!selfWallet) {
    const navbarImgs = document.querySelectorAll('o-header img[src*="objkt"], o-button img[src*="objkt"], app-header img[src*="objkt"]');
    for (const img of navbarImgs) {
      const src = img.getAttribute('src');
      const walletMatch = src.match(/\/(?:h|v1)\/(tz[a-zA-Z0-9]+)\//);
      if (walletMatch) {
        selfWallet = walletMatch[1];
        if (!selfIds.includes(selfWallet)) {
          selfIds.push(selfWallet);
          console.log('[ObjktFilter] Detected self wallet:', selfWallet);
        }
        break;
      }
    }
  }

  // STEP 2: Resolve @handle from wallet
  // Try edit button (own profile page)
  const editLink = document.querySelector('a[href*="/edit"]');
  if (editLink) {
    const match = editLink.getAttribute('href').match(/\/@([^\/]+)\/edit/);
    if (match) {
      const handle = `@${match[1]}`;
      if (!selfIds.includes(handle)) {
        selfIds.push(handle);
        console.log('[ObjktFilter] Detected self handle from edit link:', handle);
      }
    }
  }

  // Try profile page handle element (next to the <h1> name in o-profile-identity)
  if (!selfIds.some(id => id.startsWith('@'))) {
    const profileHandle = document.querySelector('o-profile-identity span[title^="@"]')
      || document.querySelector('.composed-page-header .domain');
    if (profileHandle) {
      const handle = (profileHandle.getAttribute('title') || profileHandle.textContent).trim();
      if (handle.startsWith('@') && !selfIds.includes(handle)) {
        selfIds.push(handle);
        console.log('[ObjktFilter] Detected self handle from profile:', handle);
      }
    }
  }

  // Try matching wallet to creator attributions on the page
  if (selfWallet && !selfIds.some(id => id.startsWith('@'))) {
    const avatarImgs = document.querySelectorAll('img[src*="' + selfWallet + '"]');
    for (const img of avatarImgs) {
      const card = img.closest('o-holder-link') || img.closest('o-holder-card')
        || img.closest('app-data-resolved') || img.closest('app-user-avatar');
      if (!card) continue;
      const profileLink = card.querySelector('a[href^="/@"]');
      if (profileLink) {
        const href = profileLink.getAttribute('href');
        const afterAt = href.slice(2);
        if (!afterAt.includes('/')) {
          const handle = `@${afterAt}`;
          if (!selfIds.includes(handle)) {
            selfIds.push(handle);
            console.log('[ObjktFilter] Resolved self handle from page:', handle);
          }
          break;
        }
      }
    }
  }

  // Persist to storage so popup can display it
  if (selfIds.length > 0) {
    chrome.storage.local.set({ selfIds });
  }
}

function isSelf(creatorId) {
  return selfIds.includes(creatorId);
}

// --- Storage ---

function loadBlacklist() {
  chrome.storage.local.get(['blacklist', 'filteringEnabled'], (result) => {
    if (chrome.runtime.lastError) {
      console.error('[ObjktFilter] Storage read error:', chrome.runtime.lastError.message);
      return;
    }
    blacklist = new Set(result.blacklist || []);
    filteringEnabled = result.filteringEnabled !== undefined ? result.filteringEnabled : true;
    if (filteringEnabled) filterResults();
  });
}

// --- Creator ID extraction ---

function extractCreatorId(href) {
  if (!href) return null;
  const usersMatch = href.match(/\/users\/([^\/\?]+)/);
  const handleMatch = href.match(/\/@([^\/\?]+)/);
  if (usersMatch) return usersMatch[1];
  if (handleMatch) return `@${handleMatch[1]}`;
  return null;
}

// --- Find the card container for a given element ---

function findCardContainer(el) {
  // Try known selectors first (fast, no layout thrashing)
  return el.closest('o-card-list-item')
    || el.closest('.result-item')
    || el.closest('app-token-card')
    || el.closest('.token-card')
    || el.closest('article')
    || el.closest('[class*="TokenCard"]')
    || el.closest('[class*="token-card"]')
    || findGridChild(el);
}

// Zones to never touch: nav/header chrome, profile header/tabs, follower-followee UI
const EXCLUDED_ZONES = 'nav, header, [role="tablist"], o-follower-followee, o-follower-followee-modal, '
  + 'o-profile-identity, o-hero-strip-background, app-tabs, app-user-hero, app-follower-followee, .composed-page-header';

// Walk up to find a grid/flex child without getComputedStyle
function findGridChild(el) {
  let node = el.parentElement;
  let depth = 0;
  while (node && node !== document.body && depth < 8) {
    const parent = node.parentElement;
    if (parent && parent.children.length > 2) {
      // Multiple siblings = likely a grid/list of cards
      return node;
    }
    node = parent;
    depth++;
  }
  return null;
}

// --- Filter (hide) results ---

function filterResults() {
  if (!filteringEnabled || blacklist.size === 0) return;

  const creatorLinks = document.querySelectorAll('a[href*="/users/"], a[href^="/@"]');

  creatorLinks.forEach(link => {
    // Skip nav, tabs, profile headers
    if (link.closest(EXCLUDED_ZONES)) return;

    const creatorId = extractCreatorId(link.getAttribute('href'));
    if (!creatorId || !blacklist.has(creatorId) || isSelf(creatorId)) return;

    const container = findCardContainer(link);
    if (container && !container.dataset.objktFiltered) {
      container.dataset.objktFiltered = 'true';
      container.style.display = 'none';
    }
  });
}

// --- Inject block buttons on result cards ---

function injectCardButtons() {
  if (!filteringEnabled) return;

  // Find creator profile links that haven't been processed
  const creatorLinks = document.querySelectorAll('a[href*="/users/"]:not([data-objkt-btn]), a[href^="/@"]:not([data-objkt-btn])');

  creatorLinks.forEach(link => {
    link.setAttribute('data-objkt-btn', 'true');

    // HARD EXCLUSION: never inject in navigation, tabs, profile headers, follower sections
    if (link.closest(EXCLUDED_ZONES)) return;

    const href = link.getAttribute('href');

    // Only match bare profile links: /@username or /users/tz1... (no sub-paths)
    // Skip tab/nav links like /@user/created, /@user/owned, etc.
    if (href.startsWith('/@')) {
      const afterAt = href.slice(2);
      if (afterAt.includes('/')) return; // has sub-path, skip
    }
    if (href.includes('/users/')) {
      const afterUsers = href.split('/users/')[1];
      if (afterUsers && afterUsers.includes('/')) return;
    }

    const creatorId = extractCreatorId(href);
    if (!creatorId) return;

    // Never show block button on own content
    if (isSelf(creatorId)) return;

    if (blacklist.has(creatorId)) return;

    // STRICT: only inject inside the creator-attribution wrapper of a token card
    const dataResolved = link.closest('o-holder-link') || link.closest('app-data-resolved');
    if (!dataResolved) return;

    // The holder-link wrapper itself clips overflow (overflow-hidden) and gets fully
    // consumed by long names/handles, so the button must live OUTSIDE it, as a sibling
    // in its parent row, not appended inside it.
    const btnHost = dataResolved.parentElement || dataResolved;

    // Skip if already has a button
    if (btnHost.querySelector('.objkt-filter-block-btn')) return;

    const container = findCardContainer(link);

    const btn = document.createElement('span');
    btn.className = 'objkt-filter-block-btn';
    btn.title = 'Filter this creator';
    btn.innerHTML = '&#x2715;';
    btn.style.cssText = 'cursor:pointer;color:#666;font-size:11px;margin-left:2px;padding:2px 4px;border-radius:3px;display:inline-flex;align-items:center;line-height:1;vertical-align:middle;flex-shrink:0;white-space:nowrap;';

    btn.addEventListener('mouseenter', () => { btn.style.color = '#ff4444'; btn.style.background = 'rgba(255,68,68,0.15)'; });
    btn.addEventListener('mouseleave', () => { btn.style.color = '#666'; btn.style.background = 'none'; });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      blockCreatorFromCard(creatorId, link, container || dataResolved);
    });

    btnHost.appendChild(btn);
  });
}

function blockCreatorFromCard(creatorId, link, container) {
  // Extract username (first truncate span holds the display name; later ones hold the @handle)
  const nameEl = link.querySelector('span.truncate') || link.querySelector('b') || link.querySelector('span');
  const username = nameEl ? nameEl.textContent.trim() : link.textContent.trim();

  // Extract avatar (wallet-keyed thumb path, distinct from the token's own artwork thumb)
  const avatarImg = container.querySelector('img[src*="/h/tz"]');
  const avatarUrl = avatarImg ? avatarImg.getAttribute('src') : null;

  chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
    if (chrome.runtime.lastError) {
      console.error('[ObjktFilter] Storage error:', chrome.runtime.lastError.message);
      return;
    }

    const bl = result.blacklist || [];
    const un = result.usernames || {};
    const av = result.avatars || {};

    if (bl.includes(creatorId)) return;

    bl.push(creatorId);
    if (username) un[creatorId] = username;
    if (avatarUrl) av[creatorId] = avatarUrl;

    chrome.storage.local.set({ blacklist: bl, usernames: un, avatars: av }, () => {
      if (chrome.runtime.lastError) {
        console.error('[ObjktFilter] Write error:', chrome.runtime.lastError.message);
        return;
      }
      // Update local state and hide immediately
      blacklist = new Set(bl);
      container.dataset.objktFiltered = 'true';
      container.style.display = 'none';
    });
  });
}

// --- Inject Filter button into the followers/following modal rows (o-follower-followee-modal) ---

function injectPopoverButtons() {
  if (!filteringEnabled) return;

  const rows = document.querySelectorAll('o-follower-followee-modal li:not([data-filter-injected])');

  rows.forEach(row => {
    row.setAttribute('data-filter-injected', 'true');

    const profileLink = row.querySelector('a[href^="/@"]') || row.querySelector('a[href*="/users/"]');
    if (!profileLink) return;

    const href = profileLink.getAttribute('href');
    const creatorId = extractCreatorId(href);
    if (!creatorId) return;

    // Never show filter button on own profile
    if (isSelf(creatorId)) return;

    if (row.querySelector('.objkt-filter-filter-btn')) return;

    // Username: the bold display-name link ("Ricky-D")
    const nameEl = row.querySelector('a.font-medium') || profileLink;
    const username = nameEl.textContent.trim();

    // Avatar: wallet-keyed thumb path, not any other artwork thumb
    const avatarImg = row.querySelector('img[src*="/h/tz"]');
    const avatarUrl = avatarImg ? avatarImg.getAttribute('src') : null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'objkt-filter-filter-btn';
    btn.title = 'Filter this creator';
    btn.textContent = 'Filter';
    btn.style.cssText = 'cursor:pointer;color:#4DAA6E;background:rgba(77,170,110,0.12);border:none;border-radius:0.5rem;padding:0.3rem 0.7rem;font-size:12px;font-weight:500;flex-shrink:0;';

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
        if (chrome.runtime.lastError) return;

        const bl = result.blacklist || [];
        const un = result.usernames || {};
        const av = result.avatars || {};

        if (bl.includes(creatorId)) return;

        bl.push(creatorId);
        if (username) un[creatorId] = username;
        if (avatarUrl) av[creatorId] = avatarUrl;

        chrome.storage.local.set({ blacklist: bl, usernames: un, avatars: av }, () => {
          if (chrome.runtime.lastError) return;
          blacklist = new Set(bl);
          row.remove();
          filterResults();
        });
      });
    });

    row.appendChild(btn);
  });
}

// --- Right-click context menu support ---
// The right-click can land on the artwork image rather than the creator's own name link,
// so resolve the creator from the whole card under the cursor and hand it to background.js
// ahead of time (it can't see the clicked element itself).

document.addEventListener('contextmenu', (e) => {
  const card = findCardContainer(e.target);
  const holderLink = card ? card.querySelector('o-holder-link a[href^="/@"], o-holder-link a[href*="/users/"]') : null;
  const link = holderLink || e.target.closest?.('a[href^="/@"], a[href*="/users/"]');
  if (!link || link.closest(EXCLUDED_ZONES)) {
    chrome.runtime.sendMessage({ action: 'setContextCreator', data: null }).catch(() => {});
    return;
  }

  const href = link.getAttribute('href');
  const creatorId = extractCreatorId(href);
  if (!creatorId) {
    chrome.runtime.sendMessage({ action: 'setContextCreator', data: null }).catch(() => {});
    return;
  }

  const nameEl = link.querySelector('span.truncate') || link.querySelector('b') || link.querySelector('span');
  const username = nameEl ? nameEl.textContent.trim() : link.textContent.trim();
  const avatarImg = (card || link).querySelector('img[src*="/h/tz"]');
  const avatarUrl = avatarImg ? avatarImg.getAttribute('src') : null;

  chrome.runtime.sendMessage({ action: 'setContextCreator', data: { creatorId, username, avatarUrl } }).catch(() => {});
}, true);

// --- Observers ---

let debounceTimer = null;
let lastUrl = location.href;

function debouncedUpdate(mutations) {
  // Skip if no nodes were actually added
  if (mutations && !mutations.some(m => m.addedNodes.length > 0)) return;

  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    // Check for SPA navigation
    if (location.href !== lastUrl) {
      lastUrl = location.href;
    }
    if (!selfIds.some(id => id.startsWith('@'))) detectSelf();
    if (filteringEnabled) {
      filterResults();
      injectCardButtons();
      injectPopoverButtons();
    }
  }, 250);
}

const observer = new MutationObserver(debouncedUpdate);
observer.observe(document.body, { childList: true, subtree: true });

// Listen for storage changes
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local') {
    if (changes.blacklist) {
      blacklist = new Set(changes.blacklist.newValue || []);
      if (filteringEnabled) filterResults();
    }
    if (changes.filteringEnabled) {
      filteringEnabled = changes.filteringEnabled.newValue !== false;
      if (filteringEnabled) {
        filterResults();
        injectCardButtons();
      } else {
        // Show all hidden cards when disabled
        document.querySelectorAll('[data-objkt-filtered]').forEach(el => {
          el.style.display = '';
          el.removeAttribute('data-objkt-filtered');
        });
      }
    }
  }
});

// Listen for messages from background
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'creatorFiltered') {
    if (!blacklist.has(message.creatorId)) {
      blacklist.add(message.creatorId);
      if (filteringEnabled) filterResults();
    }
  }
});

// Init
loadBlacklist();
setTimeout(() => {
  detectSelf();
  if (filteringEnabled) {
    injectCardButtons();
    injectPopoverButtons();
  }
}, 500);
