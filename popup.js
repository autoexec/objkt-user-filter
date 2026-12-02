// Generate QR code for Tezos address
function generateQRCode() {
  const address = 'tz1WevcEJ5GkiWNeMwA1QANmqvdWYabvxPjg';
  const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(address)}`;
  document.getElementById('qrCode').src = qrCodeUrl;
}

// View management
function showMainView() {
  document.getElementById('mainView').classList.remove('hidden');
  document.getElementById('manageView').classList.remove('active');
  document.getElementById('donationView').classList.remove('active');
  document.body.classList.remove('donation-active');
  document.body.classList.remove('manage-active');
}

function showManageView() {
  document.getElementById('mainView').classList.add('hidden');
  document.getElementById('manageView').classList.add('active');
  document.getElementById('donationView').classList.remove('active');
  document.body.classList.add('manage-active');

  currentSearch = '';
  document.getElementById('searchInput').value = '';

  chrome.storage.local.get(['sortMode'], (result) => {
    currentSort = result.sortMode || 'date-desc';
    document.getElementById('sortSelect').value = currentSort;
    loadFilteredList();
  });
}

function showDonationView() {
  document.getElementById('mainView').classList.add('hidden');
  document.getElementById('manageView').classList.remove('active');
  document.getElementById('donationView').classList.add('active');
  document.body.classList.add('donation-active');
}

// Load filtered count for main view
function loadFilteredCount() {
  chrome.storage.local.get(['blacklist'], (result) => {
    const blacklist = result.blacklist || [];
    document.getElementById('filteredCount').textContent = blacklist.length;
  });
}

// Sort/search state (persisted sort mode, in-memory search query)
let currentSort = 'date-desc';
let currentSearch = '';

function sortCreatorIds(blacklist, usernames, mode) {
  const ids = [...blacklist];
  if (mode === 'alpha-asc' || mode === 'alpha-desc') {
    ids.sort((a, b) => (usernames[a] || a).toLowerCase().localeCompare((usernames[b] || b).toLowerCase()));
    if (mode === 'alpha-desc') ids.reverse();
  } else if (mode === 'date-desc') {
    ids.reverse(); // blacklist array is insertion order (oldest first)
  }
  // date-asc: keep insertion order as-is
  return ids;
}

// Load filtered list for manage view
function loadFilteredList() {
  chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
    const blacklist = result.blacklist || [];
    const usernames = result.usernames || {};
    const avatars = result.avatars || {};
    const list = document.getElementById('creatorList');
    const count = document.getElementById('manageFilteredCount');

    list.innerHTML = '';

    const total = blacklist.length;
    count.textContent = total === 1 ? '1 filtered' : `${total} filtered`;

    if (total === 0) {
      list.innerHTML = '<div class="empty">No filtered users yet.<br>Right-click the artwork or their name to filter them.</div>';
      return;
    }

    const query = currentSearch.trim().toLowerCase();
    let visibleIds = sortCreatorIds(blacklist, usernames, currentSort);
    if (query) {
      visibleIds = visibleIds.filter(creatorId => {
        const name = (usernames[creatorId] || '').toLowerCase();
        return creatorId.toLowerCase().includes(query) || name.includes(query);
      });
    }

    if (visibleIds.length === 0) {
      list.innerHTML = '<div class="empty">No matches found.</div>';
      return;
    }

    visibleIds.forEach(creatorId => {
      const item = document.createElement('div');
      item.className = 'creator-item';

      if (avatars[creatorId]) {
        const avatar = document.createElement('img');
        avatar.className = 'creator-avatar';
        avatar.src = avatars[creatorId];
        avatar.width = 30;
        avatar.height = 30;
        avatar.loading = 'lazy';
        item.appendChild(avatar);
      }

      const info = document.createElement('div');
      info.className = 'creator-info';

      const name = document.createElement('a');
      name.className = 'creator-name';
      name.textContent = usernames[creatorId] || creatorId;
      name.href = creatorId.startsWith('@')
        ? `https://objkt.com/${creatorId}`
        : `https://objkt.com/users/${creatorId}`;
      name.target = '_blank';
      info.appendChild(name);

      if (usernames[creatorId]) {
        const address = document.createElement('div');
        address.className = 'creator-address';
        address.textContent = creatorId;
        info.appendChild(address);
      }

      const removeBtn = document.createElement('button');
      removeBtn.className = 'unfilter-btn';
      removeBtn.textContent = 'Remove';
      removeBtn.onclick = () => removeCreator(creatorId);

      item.appendChild(info);
      item.appendChild(removeBtn);
      list.appendChild(item);
    });
  });
}

function removeCreator(creatorId) {
  chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
    const blacklist = result.blacklist || [];
    const usernames = result.usernames || {};
    const avatars = result.avatars || {};
    const updated = blacklist.filter(id => id !== creatorId);

    delete usernames[creatorId];
    delete avatars[creatorId];

    chrome.storage.local.set({ blacklist: updated, usernames, avatars }, () => {
      loadFilteredList();
      loadFilteredCount();
      chrome.tabs.query({ url: "https://objkt.com/*" }, (tabs) => {
        tabs.forEach(tab => chrome.tabs.reload(tab.id));
      });
    });
  });
}

function clearAll() {
  if (confirm('Remove all filtered users?')) {
    chrome.storage.local.set({ blacklist: [], usernames: {}, avatars: {} }, () => {
      loadFilteredList();
      loadFilteredCount();
      chrome.tabs.query({ url: "https://objkt.com/*" }, (tabs) => {
        tabs.forEach(tab => chrome.tabs.reload(tab.id));
      });
    });
  }
}

function copyAddress() {
  const address = 'tz1WevcEJ5GkiWNeMwA1QANmqvdWYabvxPjg';
  navigator.clipboard.writeText(address).then(() => {
    const btn = document.getElementById('copyBtn');
    btn.textContent = 'Copied!';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = 'Copy Address';
      btn.classList.remove('copied');
    }, 2000);
  });
}

// Export blacklist as JSON file
function exportBlacklist() {
  chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
    const data = {
      version: 1,
      exported: new Date().toISOString(),
      blacklist: result.blacklist || [],
      usernames: result.usernames || {},
      avatars: result.avatars || {}
    };

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const now = new Date();
    const stamp = String(now.getFullYear()).slice(2)
      + String(now.getMonth() + 1).padStart(2, '0')
      + String(now.getDate()).padStart(2, '0')
      + '_' + String(now.getHours()).padStart(2, '0')
      + String(now.getMinutes()).padStart(2, '0');
    const a = document.createElement('a');
    a.href = url;
    a.download = 'objkt_filter_backup_' + stamp + '.json';
    a.click();
    URL.revokeObjectURL(url);
  });
}

// Import blacklist from JSON file (merge with existing)
function importBlacklist(file) {
  const status = document.getElementById('importStatus');

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const data = JSON.parse(e.target.result);

      if (!data.blacklist || !Array.isArray(data.blacklist)) {
        status.textContent = 'Invalid file format';
        status.className = 'import-status error';
        return;
      }

      chrome.storage.local.get(['blacklist', 'usernames', 'avatars'], (result) => {
        const existing = result.blacklist || [];
        const usernames = result.usernames || {};
        const avatars = result.avatars || {};
        let added = 0;

        data.blacklist.forEach(id => {
          if (!existing.includes(id)) {
            existing.push(id);
            added++;
          }
          if (data.usernames && data.usernames[id]) usernames[id] = data.usernames[id];
          if (data.avatars && data.avatars[id]) avatars[id] = data.avatars[id];
        });

        chrome.storage.local.set({ blacklist: existing, usernames, avatars }, () => {
          status.textContent = added + ' new users imported, ' + existing.length + ' total';
          status.className = 'import-status success';
          loadFilteredList();
          loadFilteredCount();
          setTimeout(() => { status.textContent = ''; status.className = 'import-status'; }, 4000);
        });
      });
    } catch (err) {
      status.textContent = 'Failed to parse file';
      status.className = 'import-status error';
    }
  };
  reader.readAsText(file);
}

// Event listeners
document.getElementById('manageBtn').onclick = showManageView;
document.getElementById('thanksLink').onclick = showDonationView;
document.getElementById('backBtn').onclick = showMainView;
document.getElementById('closeBtn').onclick = showMainView;
document.getElementById('clearAll').onclick = clearAll;
document.getElementById('copyBtn').onclick = copyAddress;
document.getElementById('exportBtn').onclick = exportBlacklist;
document.getElementById('importBtn').onclick = () => document.getElementById('importFile').click();
document.getElementById('importFile').onchange = (e) => {
  if (e.target.files[0]) importBlacklist(e.target.files[0]);
  e.target.value = '';
};

document.getElementById('sortSelect').onchange = function() {
  currentSort = this.value;
  chrome.storage.local.set({ sortMode: currentSort });
  loadFilteredList();
};

document.getElementById('searchInput').oninput = function() {
  currentSearch = this.value;
  loadFilteredList();
};

// Toggle filtering - now actually works
document.getElementById('enableToggle').onchange = function() {
  chrome.storage.local.set({ filteringEnabled: this.checked });
};

// Load toggle state
chrome.storage.local.get(['filteringEnabled'], (result) => {
  const enabled = result.filteringEnabled !== undefined ? result.filteringEnabled : true;
  document.getElementById('enableToggle').checked = enabled;
});

// Load self-detection display
function loadSelfDisplay() {
  chrome.storage.local.get(['selfIds'], (result) => {
    const selfIds = result.selfIds || [];
    const el = document.getElementById('selfDisplay');
    if (selfIds.length > 0) {
      const handle = selfIds.find(id => id.startsWith('@')) || selfIds[0];
      // Truncate long wallet addresses: tz1Wevc...bvxPjg
      let display = handle;
      if (!handle.startsWith('@') && handle.length > 16) {
        display = handle.slice(0, 8) + '...' + handle.slice(-6);
      }
      el.textContent = 'Logged in as: ' + display;
    } else {
      el.textContent = 'Reload page to detect user';
    }
  });
}

// Initialize
loadFilteredCount();
loadSelfDisplay();
generateQRCode();
