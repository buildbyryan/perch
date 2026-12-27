# Perch

**Calm, Arc-like browsing in Chrome.** Perch adds a sidebar with spaces, pinned tabs, favorites and folders, plus a command bar. It slides out from the left edge of the page, and you stay in Chrome.

Perch is for people who want to keep Arc’s sidebar without leaving Chrome. If Arc’s sidebar file is still on your Mac, Perch can look for it and import your spaces, pinned tabs, favorites, folders and today’s tabs.

<img alt="Animated demo: the mouse moves to the left edge of the page and Perch's sidebar slides out over it; clicking a tab in the sidebar switches the page, and the sidebar tucks away when the mouse moves off" src="docs/images/demo.gif" width="800">

[Available on the Chrome Web Store](https://chromewebstore.google.com/detail/gjcbiohhoapmmaigfjnoacbjnbbkbegi) · [Privacy policy](PRIVACY.md) · [中文说明](README.zh-CN.md)

## Why Perch

- It's calm. The sidebar stays hidden until your mouse reaches the left edge of the page, and the page keeps its full width.
- You can import from Arc without hunting for files. On a Mac, Perch can look for Arc’s sidebar file. It backs up your sidebar first and shows a table with the counts after import. You can undo the import.
- It's built on Chrome's own tab groups, history and search. Free, open source, no server of its own and no analytics.

## What you get

- The sidebar slides out when you need it. Move your mouse to the left edge of the web page and pause; the sidebar slides out over the page and slides back when you move away. Pressing Esc or clicking the page also puts it away. Click the button at the top of the sidebar, or the Perch icon in the toolbar, to keep it open on every page; click it again to let it hide when the mouse leaves. It hides when something on the page goes full screen, like a video.
- Each space has its own name, color, emoji, pinned tabs and open tabs. Switch by clicking the dots at the bottom, or swipe left and right with two fingers on the trackpad.
- Perch starts with one space and leaves your existing tab groups and order alone. Perch explains the impact and lets you cancel before you create a second space. The same applies if an import would take you from one space to several. If you continue, Perch groups tabs by space in all regular Chrome windows. Tab order may change. Deleting a space or undoing the import won’t restore your previous groups or tab order. When you switch spaces, the other groups normally collapse. A group containing the active tab may stay open.
- During normal use, a tab you take out of a group stays out of it and in the same space in the sidebar. A blank new tab may return to its group after Chrome restarts, and tabs restored in a reopened window may move to the current space.
- Favorites are a grid of icons at the top, shared by all spaces.
- Pinned tabs remember their address. Drag a tab into the pinned area and it stays there. Click the space name to collapse or expand its pinned tabs. Wander off to other pages and one click takes it back to the address you pinned. If a pinned tab or favorite in the background is asleep, was restored after a restart and not opened yet, or hasn't been used for 12 hours, clicking it opens its pinned address again, so it doesn't get stuck on an expired sign-in page. The tab you're looking at is never reloaded. Pinned tabs can be grouped into folders.
- Today tabs clean themselves up. Tabs you haven't viewed for 12 hours close on their own, and you can reopen them from Recently closed. Favorites, pinned tabs, the current tab and tabs playing sound stay open. Change the time or turn it off in settings. Closed tabs are one search away in the command bar, and when three or more close at once the sidebar offers an undo.
- You can put a tab, a folder or a whole space to sleep to free memory, or keep chosen tabs awake.
- Press ⌥T (Alt+T), or click "New Tab" in the sidebar, to open the command bar and search open tabs, favorites, pinned tabs, history and archived tabs, or type an address.
- Links you open from a tab in the list are nested under it (one level deep). Closing that tab closes them too; if you close the tab of a favorite or pinned tab instead, its child tabs stay open.
- When a new tab opens an address that's already open in the same window and space, Perch switches to the open tab and closes the new one. Tabs opened from a link on a web page are left alone.
- Importing from Arc brings in spaces, favorites, pinned tabs, folders, space colors and emoji, and opens the tabs you had in Arc today. You can restore the sidebar from the backup right after importing or later from the settings menu.
- Mark a space or folder as "Don't keep history" and pages opened there are removed from your browsing history.
- Light and dark mode, English and Simplified Chinese.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/sidebar-dark.png">
  <img alt="Perch in Chrome: the sidebar floating over the left edge of a web page, with favorites, a space's pinned tabs and folder, and its open tabs" src="docs/images/sidebar-light.png" width="800">
</picture>

## Install

Perch requires Chrome 128 or later. The [Chrome Web Store](https://chromewebstore.google.com/detail/gjcbiohhoapmmaigfjnoacbjnbbkbegi) version updates automatically. A copy loaded manually does not.

### Switching to the store version

The two copies don’t share data.

1. Note the spaces, favorites, pinned tabs, folders, and settings you want to keep.
2. If you’re switching in the same Chrome profile, go to `chrome://extensions` and **turn off the copy you loaded manually**. Keep the unzipped folder in its original location. **Don’t click Remove.** Removing that copy deletes its local data.
3. Install or enable the store version and recreate what you need by hand. Don’t run both copies in the same profile.

If you have a readable `StorableSidebar.json` file, you can import the Arc data it contains. It can’t restore changes you made in Perch.

### Loading Perch manually

1. On this repository’s page, click **Code**, then **Download ZIP**. Unzip the file.
2. Open `chrome://extensions` and turn on **Developer mode** at the top right.
3. Click **Load unpacked** and select the folder that contains `manifest.json`.

## Keep it open, and the command bar

- To keep the sidebar open, click the button at the top of the sidebar, or the Perch icon in the toolbar. It applies to every page and window, and while it's on, Esc and clicks on the page don't put the sidebar away. Click again and it goes back to hiding when the mouse leaves.
- Press ⌥T on a Mac, or Alt+T on other systems, to open the command bar.

The command bar shortcut can be changed at `chrome://extensions/shortcuts`. If another extension already uses that key, Chrome leaves Perch's shortcut empty; set one there.

**Recommended on a Mac:** put Chrome in full screen (View > Enter Full Screen), then open the View menu again and uncheck Always Show Toolbar in Full Screen. Move the mouse to the top of the screen to show the toolbar again. Chrome may also briefly show the toolbar when you switch tabs.

## Importing from Arc (Mac)

You need a readable copy of Arc’s `StorableSidebar.json`. If you have a backup, you can select it manually.

A welcome page opens when you install Perch. Click **Move from Arc**:

1. Turn on one switch. Chrome only lets an extension read files on your computer after you allow it. Perch opens its own page in Chrome's extension settings; turn on **Allow access to file URLs** near the bottom. Chrome reloads Perch when you flip the switch, and the welcome page comes back by itself and carries on.
2. If your Mac asks whether Google Chrome may access data from other apps, click **Allow**.
3. Perch reads `~/Library/Application Support/Arc/StorableSidebar.json`. If the import would take you from one space to several, Perch asks before grouping tabs in all regular Chrome windows. You can go back without importing. If you proceed, the order of tabs may change. Undo restores the sidebar but won’t restore your previous Chrome tab groups or order. Perch opens Today tabs before it tries to put them to sleep, so they may contact their websites right away.
4. A summary shows what was imported, with a **Details** table that checks every count against Arc's file, and an **Undo** button.

Below the summary, Perch explains how to export your passwords from Arc and import them into Chrome. When Perch found Arc by itself, it also lists the extensions you had in Arc, each with a button to its Chrome Web Store page. At the bottom, a button lets you try sliding the sidebar out.

Rather not turn on the switch? Choose **Choose the file myself** and pick `StorableSidebar.json` yourself (in the file window, press ⌘⇧G and paste the path above). You can import again any time from the sidebar's settings menu: **Import from Arc…**.

## Why Perch asks for these permissions

When you install Perch, Chrome says it can "read and change all your data on all websites". That's because the sidebar is drawn on the left edge of the web page you're looking at, which takes a small script on every page. The script runs only in the top-level page, not in frames inside it. It adds one element of its own on top of the page (and puts it back if the page removes it), watches where the mouse is so the sidebar slides out at the left edge, and listens for Esc, clicks on the page, full-screen changes and switching tabs to put the sidebar away or hide it. With Keep open on, Esc and clicks no longer put the sidebar away; Perch only checks whether a click landed where the sidebar is, and if so the sidebar waits a moment before it accepts clicks, so a page can't cover it and trick you into clicking it. It also keeps that element shown on the top layer of the page. It doesn't read the page's text or what you type, doesn't change the page's own content or layout, and sends none of your data anywhere. Other websites can't embed Perch's sidebar and use it: it shows nothing until it checks a one-time token from Perch's own script in the same tab, and ignores clicks while anything covers it. [PRIVACY.md](PRIVACY.md) lists everything the script does.

The other permissions are for the sidebar's features: your tabs and tab groups, history search, recently closed tabs, local storage for your spaces and settings, and reading Arc's file when you import. [PRIVACY.md](PRIVACY.md) lists every permission and what it is used for.

To stop using Perch for a while, turn it off on the `chrome://extensions` page.

## Known limitations

- Perch appears on regular web pages. Chrome doesn't let extensions draw on its own pages (the New Tab page, Settings, the Extensions page, the Chrome Web Store) or on error pages, so Perch doesn't appear there and its toolbar icon is grayed out. Open any regular web page from the address bar and Perch is back. Local files work the same way unless "Allow access to file URLs" is on.
- When Chrome's own vertical tabs are on, Perch slides out to the right of them, so there are two tab lists on the left. To turn Chrome's vertical tabs off, right-click any tab in that list and choose **Show tabs horizontally**. Chrome's own row of tabs at the top of the window stays where it is; extensions can't hide it.
- A web page can stop Perch from working on that page, for example by covering the sidebar or removing it. The page can't see what's in the sidebar, and clicks don't go through while something covers it. If a web page makes something flicker over the sidebar and you click repeatedly, some of the clicks may get through to Perch.
- To stop web pages from tricking you into clicking, the sidebar waits a moment after sliding out before it accepts clicks.
- Automatic import works only on a Mac. On other systems, choose Arc's sidebar file yourself: **Import from Arc…** in the sidebar's settings menu asks for it (where Arc keeps that file on Windows hasn't been checked).
- Browsing history, Easels, Boosts and notes aren't imported from Arc. Passwords aren't either, but the welcome page shows you how to export them from Arc and import them into Chrome.
- Folders are one level deep. Arc folders inside folders become top-level folders named "Parent › Child".
- When a favorite or pinned tab isn’t open, Perch uses an imported icon or one Chrome has saved locally. If neither is available, you’ll see a generic icon.
- The browser window doesn't change color with the space; only the sidebar does.
- Extensions can't take over ⌘T, so the command bar is on ⌥T.

## Privacy

Perch stores your data on your computer and has no server of its own. With two or more spaces, Perch uses Chrome’s tab groups. If you sync tabs in Chrome, Chrome syncs those groups as it normally does. Perch uploads none of your data, and has no analytics, ads or remote code. Your spaces and settings are kept in your own Chrome profile. The only network requests Perch makes itself are for website icons. Favorites and pinned tabs that aren't open use icons already on your computer (imported from Arc, or saved by Chrome; otherwise a generic icon), and Perch makes no request to those websites or to any icon service for them. For open, archived and recently closed tabs, Perch may load icons from the addresses those sites provided to Chrome. The full policy is in [PRIVACY.md](PRIVACY.md).

## Development

There is no build step: Chrome loads the folder as is. To run it from source, clone this repository and use **Load unpacked** on its folder (the one with `manifest.json`).

- Unit tests (plain logic, Node's built-in test runner): `npm test`
- Package for the Chrome Web Store: `npm run pack` (writes `dist/perch-<version>.zip` with only the files the extension needs)

## Author

Built by Ryan (https://x.com/Ryan_AINote).

## Credits and license

Perch is a fork of the open-source project [winzipsdo/sidearc](https://github.com/winzipsdo/sidearc) (MIT), and has since been extended with the sidebar that floats over web pages, motion, importing from Arc, the command bar, automatic closing of tabs you haven't viewed in a while, and the welcome page. The Arc sidebar format follows the notes in [cra](https://github.com/VictorKildahl/cra) (MIT), and the way Arc space colors are read follows [ChromeSideBar](https://github.com/monemone-org/ChromeSideBar) (Apache-2.0); in both cases the code was written anew. See [NOTICE](NOTICE) (in Chinese) for the main changes.

Released under the [MIT License](LICENSE). The original code from winzipsdo/sidearc is Copyright (c) 2026 Neal Zheng; Perch's additions are Copyright (c) 2026 buildbyryan.

Arc is a trademark of The Browser Company. Perch is an independent project and is not affiliated with or endorsed by The Browser Company or Google.

[![As seen on Open Source Alternatives](https://www.opensourcealternatives.to/badge-osa.svg)](https://www.opensourcealternatives.to)
