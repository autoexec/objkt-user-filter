// Migrate from storage.sync to storage.local on install/update
chrome.runtime.onInstalled.addListener((details) => {
  // Dev reloads can leave a stale menu item registered under the same id, which makes
  // the next create() fail silently (lastError) and the menu item never (re)appears.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "blockCreator",
      title: "Filter This User on Objkt",
      contexts: ["link"]
    }, () => {
      if (chrome.runtime.lastError) {
        console.error('[ObjktFilter] contextMenus.create error:', chrome.runtime.lastError.message);
      }
    });
  });

  // Migrate existing data from sync to local
  if (details.reason === 'update' || details.reason === 'install') {
    chrome.storage.sync.get(['blacklist', 'usernames', 'avatars', 'filteringEnabled'], (syncData) => {
      if (syncData.blacklist && syncData.blacklist.length > 0) {
        chrome.storage.local.get(['blacklist'], (localData) => {
          if (!localData.blacklist || localData.blacklist.length === 0) {
            chrome.storage.local.set(syncData, () => {
              console.log('[ObjktFilter] Migrated', syncData.blacklist.length, 'entries from sync to local');
            });
          }
        });
      }
    });
  }
});

// Populated by content.js's own 'contextmenu' listener, which resolves the creator for
// the whole card under the cursor — not just whichever link the right-click happened to
// land on (the artwork image links to the token page, not the creator's profile).
let lastContextCreator = null;

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'setContextCreator') {
    lastContextCreator = message.data;
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "blockCreator") return;

  if (lastContextCreator && lastContextCreator.creatorId) {
    const { creatorId, username, avatarUrl } = lastContextCreator;
    console.log('[ObjktFilter] Context menu clicked, resolved from card:', creatorId, username || '');
    addToBlacklist(creatorId, username, avatarUrl, tab.id);
    return;
  }

  // Fallback: parse the right-clicked link's own URL directly (works when the creator's
  // name link itself was the right-click target)
  const url = info.linkUrl;
  console.log('[ObjktFilter] Context menu clicked, falling back to linkUrl:', url);
  let creatorId = null;
  let relativeUrl = null;

  if (!url) {
    console.warn('[ObjktFilter] No linkUrl on context menu click');
    return;
  }

  const usersMatch = url.match(/objkt\.com\/users\/([^\/\?]+)/);
  const handleMatch = url.match(/objkt\.com\/@([^\/\?]+)/);

  if (usersMatch) {
    creatorId = usersMatch[1];
    relativeUrl = `/users/${creatorId}`;
  } else if (handleMatch) {
    creatorId = `@${handleMatch[1]}`;
    relativeUrl = `/@${handleMatch[1]}`;
  }

  if (!creatorId) {
    console.warn('[ObjktFilter] Could not extract creatorId from linkUrl:', url);
    return;
  }

  // Try to extract username/avatar from the page
  chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (href) => {
      const link = document.querySelector(`a[href="${href}"]`);
      if (!link) return null;
      const nameEl = link.querySelector('span.truncate') || link.querySelector('a.font-medium')
        || link.querySelector('b') || link.querySelector('span');
      const card = link.closest('o-card-list-item, o-holder-card, o-holder-link')
        || link.closest('[class*="card"], [class*="item"], article, [class*="result"]');
      const avatarImg = card?.querySelector('img[src*="/h/tz"]')
        || link.closest('[class*="card"]')?.querySelector('img[src*="/h/tz"]');
      return {
        username: nameEl ? nameEl.textContent.trim() : null,
        avatarUrl: avatarImg ? avatarImg.getAttribute('src') : null
      };
    },
    args: [relativeUrl]
  }).then((results) => {
    const data = results?.[0]?.result || {};
    addToBlacklist(creatorId, data.username, data.avatarUrl, tab.id);
  }).catch(() => {
    addToBlacklist(creatorId, null, null, tab.id);
  });
});

function addToBlacklist(creatorId, username, avatarUrl, tabId) {
  chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
    if (chrome.runtime.lastError) {
      console.error('[ObjktFilter] Storage read error:', chrome.runtime.lastError.message);
      return;
    }

    const blacklist = result.blacklist || [];
    const usernames = result.usernames || {};
    const avatars = result.avatars || {};

    if (blacklist.includes(creatorId)) return;

    blacklist.push(creatorId);
    if (username) usernames[creatorId] = username;
    if (avatarUrl) avatars[creatorId] = avatarUrl;

    chrome.storage.local.set({ blacklist, usernames, avatars }, () => {
      if (chrome.runtime.lastError) {
        console.error('[ObjktFilter] Storage write error:', chrome.runtime.lastError.message);
        return;
      }
      console.log('[ObjktFilter] Blocked:', creatorId, username || '');
      try {
        chrome.tabs.sendMessage(tabId, { action: 'creatorFiltered', creatorId }).catch(() => {});
      } catch (e) {}
    });
  });
}
