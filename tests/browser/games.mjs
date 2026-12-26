/**
 * 每一款遊戲都開得起來，而且有畫面。兩百多款要跑一陣子，所以不在每次推送時跑。
 */
import { GAMES, contrast, gamePicture, leaveGame, openPage, startGame, waitUntil } from './kit.mjs';

/** 玻璃反光和提示訊息會讓全黑的畫面看起來也有東西，量之前先拿掉。 */
const BARE_SCREEN = '#gameboy-shell .screen-inner::after, #gameboy-shell .screen-bezel::before { background: none !important } .toast-message { display: none !important }';

async function openBare(browser, url) {
  const page = await openPage(browser, url);
  await page.addStyleTag({ content: BARE_SCREEN });
  return page;
}

/** 整片同一個顏色大約是 1 以下。 */
const hasPicture = async (page) => contrast(await gamePicture(page)) > 4;

/** 把遊戲畫面塗黑，要分得出來；分不出來的話，每一款都會過，等於沒有檢查。 */
async function canTellBlack(browser, url) {
  const page = await openBare(browser, url);
  await startGame(page, GAMES.紅白機);
  const seen = await waitUntil(() => hasPicture(page), 60_000);
  await page.addStyleTag({ content: '#gameboy-shell canvas { filter: brightness(0) }' });
  const black = !await hasPicture(page);
  await page.context().close();
  return seen && black;
}

export async function checkGames({ browser, url, each }) {
  if (!await canTellBlack(browser, url)) return ['分不出有畫面和黑畫面，這項檢查沒有作用：先修好 games.mjs 的 BARE_SCREEN'];
  const { roms } = await (await fetch(`${url}roms.json`)).json();
  const problems = [];
  // 每一頁連續開好幾款，順便檢查換遊戲。
  const groups = Array.from({ length: Math.ceil(roms.length / 12) }, (_, i) => roms.slice(i * 12, i * 12 + 12));
  await each(groups, async (games) => {
    let page = await openBare(browser, url);
    for (const game of games) {
      try {
        await startGame(page, game);
        if (!await waitUntil(() => hasPicture(page), 60_000)) problems.push(`${game.name}（${game.file}）：一直是空白畫面`);
        await leaveGame(page);
      } catch (error) {
        problems.push(`${game.name}（${game.file}）：${String(error.message ?? error).split('\n')[0]}`);
        await page.context().close();
        page = await openBare(browser, url);
      }
    }
    problems.push(...page.crashes);
    await page.context().close();
  });
  return problems;
}
