/**
 * 用真的瀏覽器檢查網站：npm run test:browser
 *
 *   --dist            檢查打包好的 dist/（預設用原始碼開一個暫時的網站）
 *   --url=<網址>      檢查已經上線的網站
 *   --only=layout     只跑其中一項（layout、saves、records、back、lobby、share、tapes、games）
 *   --update          按鈕位置是故意改的：把現在的位置記成新的標準
 *   --software        不用顯示卡，和 GitHub 上的機器一樣
 *
 * games（每一款遊戲都開一次）要跑很久，只有 --only=games 才會跑。
 */
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { checkBack } from './back.mjs';
import { checkGames } from './games.mjs';
import { openBrowser, openSite } from './kit.mjs';
import { checkLayout } from './layout.mjs';
import { checkLobby } from './lobby.mjs';
import { checkRecords } from './records.mjs';
import { checkSaves } from './saves.mjs';
import { checkShare } from './share.mjs';
import { checkTapes } from './tapes.mjs';

const { values: options } = parseArgs({ options: { dist: { type: 'boolean' }, url: { type: 'string' }, only: { type: 'string' }, update: { type: 'boolean' }, software: { type: 'boolean' } } });

const CHECKS = {
  layout: ['按鈕位置', checkLayout],
  saves: ['存檔不會不見', checkSaves],
  records: ['滿級紀錄放得進去', checkRecords],
  back: ['返回鍵與取消下載', checkBack],
  lobby: ['大廳點得到', checkLobby],
  share: ['分享連結', checkShare],
  tapes: ['錄音帶和遊戲盒子', checkTapes],
  games: ['每款遊戲都開得起來', checkGames],
};

/** 同時做幾件；太多會讓遊戲慢到等不到畫面。 */
const AT_ONCE = Math.min(4, Math.max(1, availableParallelism() - 1));
async function each(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

/** GitHub 的詳細紀錄要登入才看得到；寫成這種格式，沒過的原因會直接列在那次執行的頁面上。 */
function tellGitHub(title, problems) {
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=${title}::${problems.join('\n').replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`);
}

const site = await openSite(options);
const browser = await openBrowser(options.software);
let failed = false;
for (const [key, [title, check]] of Object.entries(CHECKS)) {
  if (key !== options.only && (options.only || key === 'games')) continue;
  const started = Date.now();
  const problems = await check({ browser, url: site.url, update: options.update, software: options.software, each }).catch((error) => [String(error.stack ?? error)]);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(problems.length ? `✗ ${title}（${seconds} 秒）` : `✓ ${title}（${seconds} 秒）`);
  for (const problem of problems) console.log(`    ${problem}`);
  if (problems.length) tellGitHub(title, problems);
  failed ||= problems.length > 0;
}
await browser.close();
await site.close();
process.exit(failed ? 1 : 0);
