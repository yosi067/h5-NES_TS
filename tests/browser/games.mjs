/**
 * 每一款遊戲都開得起來，而且有畫面。兩百多款要跑一陣子，所以不在每次推送時跑。
 */
import { contrast, gamePicture, leaveGame, openPage, startGame, waitUntil } from './kit.mjs';

export async function checkGames({ browser, url, each }) {
  const { roms } = await (await fetch(`${url}roms.json`)).json();
  const problems = [];
  // 每一頁連續開好幾款，順便檢查換遊戲。
  const groups = Array.from({ length: Math.ceil(roms.length / 12) }, (_, i) => roms.slice(i * 12, i * 12 + 12));
  await each(groups, async (games) => {
    let page = await openPage(browser, url);
    for (const game of games) {
      try {
        await startGame(page, game);
        if (!await waitUntil(async () => contrast(await gamePicture(page)) > 4, 30_000)) problems.push(`${game.name}（${game.file}）：一直是空白畫面`);
        await leaveGame(page);
      } catch (error) {
        problems.push(`${game.name}（${game.file}）：${String(error.message ?? error).split('\n')[0]}`);
        await page.context().close();
        page = await openPage(browser, url);
      }
    }
    problems.push(...page.crashes);
    await page.context().close();
  });
  return problems;
}
