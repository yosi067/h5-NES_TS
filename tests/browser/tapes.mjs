/**
 * 遊戲錄音帶和遊戲盒子：手機上錄得到、錄音的小燈不擋按鍵、存得下來，
 * 到 3D 收藏室的電腦桌聽得到；盒子和說明書翻得完、退得出來。
 */
import { DESKTOP, GAMES, PHONES, openPage, pause, sawToast, startGame, waitUntil } from './kit.mjs';

const CONTROLS = '#virtual-controller button, #virtual-controller .dpad, #virtual-controller .n64-stick, #virtual-controller .n64-dpad-mini, #virtual-controller .arcade-stick, #game-home-link, .mobile-tools-trigger';
const PLAY_TIME = 'h5emu.play-time.v1';

/** 小燈和每一顆按鍵有沒有疊在一起。 */
const lightCovers = (page) => page.evaluate((controls) => {
  const light = document.querySelector('.tape-light')?.getBoundingClientRect();
  if (!light?.width) return ['看不到錄音的小燈'];
  return [...document.querySelectorAll(controls)].filter((node) => {
    const box = node.getBoundingClientRect();
    return box.width && light.left < box.right && light.right > box.left && light.top < box.bottom && light.bottom > box.top;
  }).map((node) => `錄音的小燈疊到「${node.textContent.trim() || node.id || node.className}」`);
}, CONTROLS);

async function record(page, { file }) {
  const problems = [];
  await page.click('.mobile-tools-trigger');
  await page.locator('.tools-record:visible').click();
  await page.waitForSelector('.tape-light:not([hidden])', { timeout: 8000 }).catch(() => undefined);
  if (!await waitUntil(() => page.evaluate(() => !document.querySelector('.mobile-tools-sheet.is-open')), 2000)) problems.push('按下錄音，選單應該自己收起來');
  problems.push(...await lightCovers(page));
  const ran = await waitUntil(() => page.evaluate(() => { const text = document.querySelector('.tape-light span')?.textContent ?? ''; return Number(text.split(':')[1]) >= 3; }), 45_000);
  if (!ran) return [...problems, '錄音的時間沒有走，可能沒有收到聲音'];
  await page.locator('.tape-light').click();
  if (!await sawToast(page, '錄好了')) problems.push('停止後沒有說錄好了');
  await page.evaluate(() => window.showRomSelector());
  const played = await waitUntil(() => page.evaluate(([key, name]) => JSON.parse(localStorage.getItem(key) ?? '{}')[name], [PLAY_TIME, file]), 5000);
  if (!played || played[0] < 3 || played[0] > 60) problems.push(`遊玩時間不對：${JSON.stringify(played)}`);
  return problems;
}

/** 走進 3D 收藏室：聽剛剛錄的那卷、丟掉；再把盒子和說明書翻一遍。 */
async function visitRoom(page, url, { file }) {
  page.setDefaultTimeout(15_000);
  const problems = [], offer = (text) => page.locator(`.r3-offer button:has-text("${text}")`).click();
  await page.goto(`${url}?lobby=3d`);
  await page.waitForSelector('body.room3d-live .r3-place[data-place="desk"]', { timeout: 60_000 });
  await pause(1500);
  await page.click('.r3-place[data-place="desk"]');
  await page.locator('.r3-music .r3-tape').click();
  const label = () => page.evaluate(() => document.querySelector('.r3-music-copy').textContent);
  if (!await waitUntil(async () => /0:0\d/.test(await label()), 4000)) return [`電腦桌沒有播放錄音帶：${await label()}${await page.evaluate(() => document.querySelector('.r3-hint').textContent)}`];
  await page.locator('.r3-drop').click();
  await page.locator('#app-dialog-confirm').click();
  if (!await waitUntil(() => page.evaluate(() => document.querySelector('.r3-drop').hidden), 4000)) problems.push('丟掉最後一卷，應該回到 lo-fi');

  await page.evaluate(() => document.querySelector('.r3-view').focus());
  await page.keyboard.press('/');
  await page.fill('.r3-search-input', file.replace(/\.\w+$/, ''));
  await page.locator('.r3-hit').first().click();
  await page.locator('.r3-card .r3-box').click();
  await page.waitForSelector('.r3-offer:not([hidden])', { timeout: 8000 });
  if (!/玩/.test(await page.textContent('.r3-offer-copy small'))) problems.push('盒子沒有寫玩了多久');
  await pause(1400);
  await offer('翻到背面');
  await pause(700);
  await offer('翻開說明書');
  const at = () => page.evaluate(() => document.querySelector('.r3-offer-copy small').textContent);
  if (!await waitUntil(async () => /第 1 頁/.test(await at()), 6000)) return [...problems, '說明書打不開'];
  let pages = 1;
  for (; pages < 9; pages++) {
    await pause(1100);
    if (await page.locator('.r3-offer button:has-text("下一頁")').isDisabled()) break;
    await offer('下一頁');
  }
  if (!/^第 6 頁/.test(await at())) problems.push(`說明書沒有翻到最後：${await at()}`);
  // 一次退一層：說明書、盒子、資訊卡。
  await page.keyboard.press('Escape');
  if (!await waitUntil(() => page.locator('.r3-offer button:has-text("翻開說明書")').count(), 3000)) problems.push('合上說明書應該回到盒子');
  await pause(900);
  await page.keyboard.press('Escape');
  if (!await waitUntil(() => page.locator('.r3-card:visible').count(), 3000)) problems.push('收起盒子應該回到資訊卡');
  return problems;
}

export async function checkTapes({ browser, url, each, software }) {
  const problems = [];
  const runs = [['直拿', GAMES.紅白機], ['橫拿', GAMES.超級任天堂], ['小手機橫拿', GAMES.街機格鬥], ['小手機直拿', GAMES.N64]];
  await each(runs, async ([screen, game]) => {
    const page = await openPage(browser, url, { size: PHONES[screen], phone: true });
    await startGame(page, game);
    problems.push(...(await record(page, game)).map((text) => `${screen}，${game.file}：${text}`), ...page.crashes);
    // 沒有顯示卡的機器畫 3D 房間要好幾分鐘，只在有顯示卡的電腦上檢查。
    if (!software && screen !== '小手機橫拿' && screen !== '小手機直拿') problems.push(...(await visitRoom(page, url, game)).map((text) => `${screen}，3D 收藏室：${text}`));
    await page.context().close();
  });
  if (!software) {
    const page = await openPage(browser, url, { size: DESKTOP });
    await startGame(page, GAMES.紅白機);
    await page.keyboard.press('F6');
    if (!await waitUntil(() => page.locator('.tape-light:visible').count(), 4000)) problems.push('電腦按 F6 沒有開始錄音');
    await page.context().close();
  }
  return problems;
}
