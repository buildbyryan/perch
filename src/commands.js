// 侧边栏这边:替命令栏(src/command.js,一个单独的小窗口)在本窗口里执行选中的那一项。
// 固定项、空间这些要用侧边栏内存里的状态(绑定了哪个标签页、当前空间),所以命令栏不自己做,发消息过来

import { openItem } from './items.js';
import { addSpace, switchSpace } from './spaces.js';
import { findItem, windowId } from './store.js';
import { clearTabs } from './tabs.js';
import { reopenArchived } from './menus.js';

export async function runCommand(d) {
  switch (d.action) {
    case 'tab':
      await chrome.tabs.update(d.tabId, { active: true }).catch(() => {});
      await chrome.windows.update(d.tabWindowId ?? windowId, { focused: true }).catch(() => {});
      return;
    case 'item': {
      const hit = findItem(d.itemId);
      if (hit) await openItem(hit.item);
      return;
    }
    case 'url':
      await chrome.tabs.create({ url: d.url, windowId });
      return;
    case 'newTab':
      await chrome.tabs.create({ windowId });
      return;
    case 'search': {
      const tab = await chrome.tabs.create({ windowId });
      await chrome.search.query({ text: d.text, tabId: tab.id });
      return;
    }
    case 'space':
      return switchSpace(d.spaceId);
    case 'newSpace':
      return addSpace();
    case 'clear':
      return clearTabs();
    case 'archive':
      return reopenArchived(d.entry);
  }
}
