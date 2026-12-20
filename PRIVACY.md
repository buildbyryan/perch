# Perch Privacy Policy

Effective date: December 20, 2026

Perch stores your data on your computer and has no server of its own. Perch uses Chrome’s tab groups for spaces. Starting with version 0.1.2, automatic grouping by space starts when you have two or more spaces. If you sync tabs in Chrome, Chrome syncs those groups as it normally does. Perch uploads none of your data, and has no analytics, ads or remote code.

Perch is a Chrome extension that adds a vertical sidebar organized into spaces. The sidebar slides out over the left edge of the web pages you visit. This policy explains what Perch reads, what it stores and where, and what leaves your computer. Perch's source code is public, so anyone can check these statements.

## What Perch reads

To show and manage your tabs, Perch reads:

- Your open tabs and tab groups: each tab's address, title and icon, and which window and group it is in.
- Your browsing history, when you search from the command bar or the sidebar. Perch also notices when a page is added to your history, so it can remove pages opened in "Don't keep history" spaces and folders (see below).
- Chrome's recently closed tabs, to show the "Recently closed" list and to undo closing a tab.
- When a tab opens another tab or goes to a new address, so it can nest child tabs and merge duplicate tabs; when a tab shows an error page; and when the sidebar itself fails to load in a page.

All of this is used only to show things to you inside Perch and to carry out what you ask.

### The sidebar on web pages

To show the sidebar on the left edge of the page you're looking at, Perch runs a small script on every web page. This is why Chrome says Perch can "read and change all your data on all websites" when you install it. The script runs only in the top-level page, not inside frames embedded in it. It:

- adds one element of its own to the page, shows Perch's sidebar inside it on top of the page, and puts it back if the page removes it. It also keeps that element shown on the top layer of the page. The page keeps its full width.
- watches where the mouse is, so the sidebar slides out when the mouse rests on the left edge of the page and slides back when it moves away.
- listens for mouse clicks on the page and the Escape key, which put the sidebar away unless Keep open is on (then it only checks whether a click landed where the sidebar is), and remembers which element had keyboard focus so it can give focus back.
- notices when the page goes full screen, when you switch tabs, when the page zooms, and when the page opens a dialog or pop-up, so the sidebar can hide, close or stay out of the way.
- asks Perch's background for a one-time token (see below).

It does not read the text on the page or anything you type, does not change the page's own content or layout, and sends none of your data anywhere. The mouse position and keys it notices are used on the spot and are not saved.

The sidebar shown in the page is Perch's own page. Before it shows anything, it checks a one-time token handed over by Perch's script in the same tab, so other websites can't embed it and use it. It blocks clicks when it detects that the sidebar is covered or transparent. If an overlay flickers rapidly, some repeated clicks may still reach the sidebar.

### Importing from Arc

Importing from the Arc browser is optional and only happens when you start it.

- On a Mac, if you turn on "Allow access to file URLs" for Perch in Chrome's extension settings, Perch reads the names of the folders in your computer's Users folder (these are the account names on your Mac) to find the one that contains Arc's data. The names are used only on your computer to find the file. If more than one is found, they are shown so you can pick yours. They are not saved and not sent anywhere.
- It then reads Arc's sidebar file (~/Library/Application Support/Arc/StorableSidebar.json) and the icons Arc saved for your sidebar items (the SidebarItemsFaviconCache folder in Arc's data folder).
- After importing, it lists the extension folders inside Arc's data folder and reads each one's manifest file; for those installed from the Chrome Web Store it also reads the extension's name (including its translated name) and one icon, so it can show you which ones to install in Chrome. These are shown on the page and not saved.
- That switch technically lets extensions read any local file; Perch reads only what is listed here. While the switch is on, the sidebar also slides out on local files you open in Chrome. Your Mac may ask whether Google Chrome may access data from other apps; that prompt comes from macOS, not from Perch.
- Otherwise, Perch reads only the Arc sidebar file you choose yourself in a file picker.

Perch only reads these files, never changes them and uploads nothing. The tabs you had open in Arc today are opened in Chrome as normal tabs, so those websites are contacted when the tabs are created; Perch then tries to put them to sleep. Some tabs may continue loading. Each extension in the list has an "Install" button that opens its page on the Chrome Web Store (chromewebstore.google.com) when you click it.

## What Perch stores, and where

Everything Perch stores is in the extension's storage inside your Chrome profile on this computer. Perch does not use Chrome's sync storage.

- Your spaces, favorites, pinned tabs, folders and settings (including the icons imported from Arc). Perch remembers whether pinned tabs are collapsed in each space.
- A list of your open tabs (address, space, position, any name you gave them, when you last viewed them and when they went to sleep, and how they relate to each other and to your favorites and pinned tabs), so that after Chrome restarts Perch can match the restored tabs to your spaces again, or offer to reopen them. Starting with version 0.1.2, this list also records the tab group’s name, color and associated space, whether Perch created the group and whether you took the tab out of a group. Tabs in Incognito windows are not included.
- A list of tabs Perch closed because you hadn't viewed them for a while, with their address, title, icon address and space, so you can reopen them. At most 200 entries are kept; older ones are dropped. Starting with version 0.1.2, this list also records whether you had taken a tab out of a tab group. Tabs in Incognito windows and in "Don't keep history" spaces and folders are never closed this way, so they are never in this list.
- A snapshot of how the sidebar last looked (which includes the titles and icons of tabs shown in it), and its background color, so it appears instantly when it slides out. Starting with version 0.1.2, Perch includes the pinned area’s expanded or collapsed state in this snapshot and skips the snapshot in Incognito windows.
- Records used while Chrome is running: which space each open tab belongs to, which tab it was opened from, any name you gave it, when you last viewed it and when it went to sleep, the last few tabs you left in each window, a copy of the list of open tabs above, the sidebar's scroll position, and one-time security tokens that expire after a minute. Starting with version 0.1.2, this also records whether you took a tab out of a tab group. These are cleared when you quit Chrome; the list of open tabs itself stays on your computer.
- Starting with version 0.1.2, when you close a tab you had taken out of a tab group, Perch keeps one record: a checksum computed from its address (not the address itself) and its space, so it can return to the same space if you reopen it. At most 50 are kept, and they are cleared when you quit Chrome. Tabs in Incognito windows and "Don't keep history" spaces and folders are not recorded, except for the cases described below.
- A page opened in a new tab from a pinned tab in a "Don't keep history" folder is a regular tab outside that folder. Unless its space is also set to "Don't keep history", it remains in your browsing history. If Perch later closes it because you have not viewed it for a while, it may also appear in the recently closed list.
- Starting with version 0.1.2, Perch may retain a record in one rare case. This can happen if you import a space from Arc, set that space to "Don't keep history", take tabs out of their groups and then undo the import. The record contains a checksum derived from the address, not the address itself, and is cleared when Chrome quits.
- The time you last clicked in the sidebar on a web page, so it stays visible when that click opens or switches tabs. This contains nothing from the web page.
- Perch remembers whether you turned on Keep open. This setting is stored only on your device.
- If you import from Arc: a backup of your Perch sidebar, so you can restore it later. This backup doesn’t restore your previous Chrome tab groups or tab order.

## What leaves your computer

Perch has no server of its own and doesn’t send your browsing data to its developer. Perch has no account, no tracking, and runs no remote code.

The only network requests Perch makes on its own are for website icons. For open, archived and recently closed tabs, Perch may load an icon from the address the site provided to Chrome. The server hosting the icon can receive that request. Favorites and pinned tabs that aren't open, and history results, use icons already on your computer: the icons brought over from Arc, or the website icons Chrome has already saved. Starting with version 0.1.2, the sidebar can also check Chrome’s local cache for the site’s home page icon when showing a favorite or pinned tab. If no icon is available, it shows a generic icon. These local lookups don’t send requests to websites or icon services.

Everything else goes through Chrome in the ordinary way, as it would without Perch:

- Opening a favorite, pinned tab, history entry or address loads that page.
- When you type something that is not a web address and press Enter, Chrome searches it with your own default search engine.
- If you have Chrome Sync turned on, Chrome syncs your browsing history and open tabs as it normally does. Spaces use Chrome's tab groups, so the groups' names, colors and tabs sync along with Chrome's tab groups. Perch's own data (favorites, pinned tabs, folders and settings) stays on this computer and is not synced.

## Tabs Perch closes by itself

Besides closing tabs when you ask, Perch closes tabs on its own in three cases:

- Tabs you haven't viewed for a while. By default, a tab you haven't gone into for 12 hours is closed and kept in the list above, under Archived in "Recently closed". The tab you're on, tabs playing sound, Chrome's own pinned tabs, the tabs of favorites and pinned tabs, and tabs you keep awake are never closed this way. You can choose another time, or turn this off, in the "Close tabs not viewed in" setting.
- When a new tab that you didn't open from a web page (for example, a link opened from another app, or an address typed into a new tab) goes to an address that is already open in the same window and space, or is one of your favorites or pinned tabs that is already open there, Perch switches to the tab that was already open and closes the new one. This also happens if the new page redirects itself to such an address within 10 seconds of loading. Tabs you open from a link on a web page are never closed this way.
- When you close a tab, the child tabs nested under it close with it, even if you have moved them to another window. If the tab you close belongs to a favorite or a pinned tab, its child tabs stay open.

## Changes to your browsing history

Perch removes pages from Chrome's browsing history only in these cases:

- You mark a space or folder as "Don't keep history": pages opened there are removed from your history as they are visited, and pages open there at that moment are removed too.
- You click the remove button next to a history entry in the sidebar's search results.

Chrome removes history by address, so all earlier visits to that same address are removed as well.

## Permissions

- Access to all websites (<all_urls>) and the script on every page: to show the sidebar on the left edge of web pages, as described above.
- scripting: to add that same script to pages that were already open when Perch was installed, updated or re-enabled, or after Chrome restarts, and to a page where the sidebar is missing when you click the Perch icon.
- tabs: to list your open tabs with their titles, addresses and icons, including Chrome's own pages such as Settings and the New Tab page, which site access doesn't cover; to switch, open, close, move and group them when you ask; and to close tabs in the three cases above.
- tabGroups: spaces use Chrome's tab groups; switching spaces expands and collapses these groups.
- storage: to keep the data listed above on this computer.
- favicon: to show site icons from Chrome's local icon cache.
- search: to search what you typed with your own default search engine.
- clipboardWrite: to copy a page's address when you choose "Copy link" or "Copy current URL". Perch never reads your clipboard.
- sessions: to show "Recently closed" and to reopen a tab when you undo closing it.
- history: to search your history and to remove history as described above.
- webNavigation: to nest a tab opened from another tab under it, to merge duplicate tabs, to notice error pages, where the sidebar can't be drawn, and to notice when the sidebar itself fails to load in a page.
- alarms: to check every 10 minutes for tabs you haven't viewed for the chosen time, if that setting is on.
- Access to file URLs (file:///*): for importing from Arc on a Mac. It only works after you turn on "Allow access to file URLs" yourself; it is off by default. With that switch on, the sidebar also appears on local files you open.

## Sharing, selling and Limited Use

Perch does not sell your data, does not transfer it to anyone, does not use it for advertising, and does not use it to determine credit-worthiness or for lending purposes. It uses the data only for the features described above.

The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## Deleting your data

Uninstalling Perch deletes everything it stored, including the backup made when importing from Arc. Turning off the "Close tabs not viewed in" setting stops Perch from adding tabs to the archived list; entries you reopen are removed from the list. Pages removed from your browsing history by Perch are removed by Chrome and cannot be restored by Perch.

## Changes to this policy

If this policy changes, this page will be updated and will show the new effective date.

## Contact

Questions about this policy: open an issue at https://github.com/buildbyryan/perch/issues
