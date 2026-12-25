/**
 * 手機的返回鍵：一次退一步，玩到一半不會直接離開網站；下載到一半可以取消。
 */
import { GAMES, PHONES, openPage, pause, waitForGame, waitUntil } from './kit.mjs';

/** 現在停在哪裡。 */
function whereAmI(page) {
  return page.evaluate(() => {
    const shown = (id) => !document.getElementById(id).hidden;
    if (shown('app-dialog-overlay')) return '詢問';
    if (shown('game-loading-overlay')) return '載入中';
    if (document.body.classList.contains('mobile-tools-open')) return '選單';
    if (document.body.classList.contains('game-active')) return '遊戲';
    return document.getElementById('rom-browser-header').classList.contains('is-visible') ? '清單' : '首頁';
  }).catch(() => '離開網站了');
}

export async function checkBack({ browser, url }) {
  const page = await openPage(browser, url, { size: PHONES.直拿, phone: true });
  const problems = [];
  const expect = async (what, wanted) => {
    if (await waitUntil(async () => await whereAmI(page) === wanted, 5000)) return;
    problems.push(`${what}：應該在「${wanted}」，卻在「${await whereAmI(page)}」`);
  };
  const back = async () => {
    await page.goBack({ timeout: 3000 }).catch(() => undefined);
    await pause(300);
  };
  const pick = (game) => page.locator(`.rom-item[data-file="${encodeURIComponent(game.file)}"]`).click();

  await page.click('.machine-card[data-system="nes"]');
  await expect('點主機', '清單');
  await back();
  await expect('在清單按返回', '首頁');

  await page.click('.machine-card[data-system="nes"]');
  await pick(GAMES.紅白機);
  await waitForGame(page, GAMES.紅白機.file);
  await back();
  await expect('玩遊戲時按返回', '詢問');
  await page.click('#app-dialog-cancel');
  await expect('選不離開', '遊戲');
  await page.click('.mobile-tools-trigger');
  await expect('打開 ☰', '選單');
  await back();
  await expect('選單開著按返回', '遊戲');
  await back();
  await page.click('#app-dialog-confirm');
  await expect('選離開', '首頁');

  // 把網路調慢，才來得及在下載途中取消。
  const network = await page.context().newCDPSession(page);
  await network.send('Network.enable');
  const setSpeed = (bytes) => network.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: bytes, uploadThroughput: bytes });
  await setSpeed(2_000_000);
  await page.click('.machine-card[data-system="arcade"]');
  await pick(GAMES.街機格鬥);
  if (!await waitUntil(() => page.evaluate(() => /MB（\d+%）/.test(document.getElementById('game-loading-status').textContent)), 20_000)) problems.push('下載畫面沒有寫大小');
  await page.click('#game-loading-cancel');
  await expect('下載時按取消', '清單');
  await pick(GAMES.街機格鬥);
  await expect('再開一次', '載入中');
  await pause(1000);
  await back();
  await expect('下載時按返回', '清單');
  await setSpeed(-1);
  await pick(GAMES.街機格鬥);
  await waitForGame(page, GAMES.街機格鬥.file);
  await expect('取消過的遊戲再開一次', '遊戲');

  problems.push(...page.crashes);
  await page.context().close();
  return problems;
}
