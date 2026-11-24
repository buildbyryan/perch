// 查浏览历史(侧边栏搜索和命令栏共用)。chrome.history.search 对中文、日文、韩文按「词」匹配:
// 搜「路线」找得到「自驾路线」,找不到「路线图模板」(Chrome 把它切成「路线图」「模板」两个词),和标签页的搜法(包含就算)对不上。
// 所以搜索词里有这几种文字时,再把最近的历史记录取出来,按标签页一样的规则(matchScore,标题包含搜索词)自己找一遍,合在一起。
// 结果和 chrome.history.search 一样按最近访问排在前面

import { CJK, matchScore } from './logic.js';

// 自己找的时候最多翻多少条最近的历史记录(5000 条历史时,两次查询一起约 30 毫秒)
const RECENT = 3000;

export async function searchHistory(q, { startTime, maxResults }) {
  const search = (text, n) => chrome.history.search({ text, startTime, maxResults: n }).catch(() => []);
  if (!CJK.test(q)) return search(q, maxResults);
  const [found, recent] = await Promise.all([search(q, maxResults), search('', RECENT)]);
  const have = new Set(found.map((x) => x.url));
  const more = recent.filter((x) => !have.has(x.url) && matchScore(q, x.title) > 0);
  return [...found, ...more].sort((a, b) => (b.lastVisitTime ?? 0) - (a.lastVisitTime ?? 0)).slice(0, maxResults);
}
