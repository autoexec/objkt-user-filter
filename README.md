# Objkt User Filter

A small browser extension for [objkt.com](https://objkt.com) (the Tezos NFT marketplace) that lets you hide artists you don't want to see — their tokens disappear from search results, feeds, profiles, everywhere.

**Not on the Chrome Web Store, on purpose.** See [Why GitHub-only](#why-github-only) below.

## What it does

Three ways to filter someone:

- Click the **✕** next to a creator's name on any artwork tile. On collab tiles with several artists, one ✕ filters all of them.
- **Right-click** the artwork or their name.
- Click **"Filter"** next to anyone in a profile's followers/following list.

Filtering only hides what you see. It does **not** unfollow them or change anything on your objkt account.

## Managing your filtered list

Click the extension's icon in the browser toolbar (if it's hidden, pin it from the puzzle-piece Extensions menu) to open the popup. There you can:

- See everyone you've filtered, search by name or address, and sort the list.
- Unfilter anyone with one click. Their tokens come back right away, no page reload needed.
- **Export** your list to a file, as a backup or to move it to another browser or computer.
- **Import** a list from a file. Imports merge with your current list, so nothing gets overwritten.
- Turn filtering off and on without losing your list.
- Clear the whole list.

## Permissions, and why

The manifest asks for exactly this, nothing more:

- `storage` — to save your filtered list locally in the browser.
- `contextMenus` — for the right-click "Filter This User on Objkt" entry.
- `scripting` — to read a creator's name/avatar off the page when you filter them via right-click.
- `host_permissions`: `https://objkt.com/*` only.

No access to other sites. No wallet/clipboard access. No network calls to anything other than objkt.com itself (loading your own blocked-user avatars, which were already loaded by the page). The entire extension is about 1,000 lines of plain, unminified JavaScript — read `content.js` and `background.js` yourself, it's not long.

## Why GitHub-only

Chrome Web Store extensions can receive silent auto-updates after approval, and dev accounts/ownership on the store have been compromised before — that's a real attack vector, and more concerning for anything used by crypto holders than a slightly less convenient install.

This repo has no auto-update mechanism at all (no `update_url` in the manifest). Installing from here means you're running exactly the code in this repo, and the only way it ever changes is if *you* `git pull` and reload it yourself. Pin to a tagged release if you want a specific, immutable version to point at.

## Install (Chrome / Brave / other Chromium browsers)

1. Download this repo (`Code → Download ZIP`, or `git clone`), and unzip it if needed.
2. Go to `chrome://extensions` (or `brave://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the extension folder (the one with `manifest.json` in it).
5. Open [objkt.com](https://objkt.com) — you should see ✕ buttons next to creators' names. Right-clicking the artwork or their name gives you a **"Filter This User on Objkt"** option.

## Updating

Pull the latest code (or download a newer release) and click the reload icon on the extension's card at `chrome://extensions` — nothing updates automatically.

## License

Free to use, modify, and share. No warranty — use at your own risk.
