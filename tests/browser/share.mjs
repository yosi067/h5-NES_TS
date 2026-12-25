/**
 * 分享連結：選單裡的分享鈕給出的網址，朋友打開就是那一款；打包好的網站上，每款遊戲的預覽頁都在。
 */
import { crc32 } from 'node:zlib';
import { GAMES, PHONES, openPage, pause, startGame, waitForGame, waitUntil } from './kit.mjs';

/** 通訊軟體看得到的東西：標題、預覽圖，而且真的有那張圖。 */
async function checkPreviews(url) {
  const { roms } = await (await fetch(`${url}roms.json`)).json(), problems = [];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (roms.length) {
      const rom = roms.shift(), id = crc32(rom.file).toString(36), response = await fetch(`${url}g/${id}/`), page = response.ok ? await response.text() : '';
      const og = (name) => new RegExp(`property="og:${name}" content="([^"]*)"`).exec(page)?.[1];
      if (!og('title')?.startsWith('來玩「') || !page.includes(`'../../?g=${id}'`)) problems.push(`${rom.name} 的預覽頁不對`);
      // 沒有設定網站網址時不放圖片（自己在本機打包）。
      const picture = og('image')?.replace(og('url').slice(0, -`g/${id}/`.length), url);
      if (picture && !(await fetch(picture, { method: 'HEAD' })).ok) problems.push(`${rom.name} 沒有預覽圖`);
    }
  }));
  return problems;
}

export async function checkShare({ browser, url }) {
  const problems = [], game = GAMES.紅白機;
  const mine = await openPage(browser, url, { size: PHONES.直拿, phone: true });
  // 手機內建的分享選單沒辦法自動操作，只看交給它的內容。
  await mine.evaluate(() => { navigator.share = async (words) => { window.shared = words; }; });
  await startGame(mine, game);
  await mine.click('.mobile-tools-trigger');
  await mine.locator('.tools-share:visible').click();
  const shared = await waitUntil(() => mine.evaluate(() => window.shared), 5000);
  await mine.context().close();
  if (!shared?.url?.startsWith(url)) return [`分享的網址不對：${JSON.stringify(shared)}`];

  const friend = await openPage(browser, shared.url, { size: PHONES.直拿, phone: true });
  await friend.waitForSelector('.invite');
  const title = await friend.textContent('.invite-title');
  if (title !== shared.title) problems.push(`分享的是「${shared.title}」，朋友看到「${title}」`);
  if (friend.url() !== url) problems.push(`邀請卡出現後，網址應該變回大廳，現在是 ${friend.url()}`);
  await friend.click('.invite-start');
  await waitForGame(friend, game.file);
  await friend.context().close();

  // 不想玩就按返回，留在大廳；連結過期也能進大廳。
  const passerby = await openPage(browser, shared.url, { size: PHONES.橫拿, phone: true });
  await passerby.waitForSelector('.invite');
  await passerby.goBack({ timeout: 3000 }).catch(() => undefined);
  await pause(300);
  if (await passerby.locator('.invite').count() || !await passerby.locator('.machine-card[data-system="nes"]').isVisible()) problems.push('邀請卡開著按返回，應該留在大廳');
  await passerby.context().close();
  const late = await openPage(browser, url, { size: PHONES.直拿, phone: true, query: '?g=zzz999' });
  if (!await waitUntil(() => late.evaluate(() => document.querySelector('.toast-message')?.textContent.includes('不在架上')), 5000)) problems.push('遊戲已經拿掉的連結，沒有說明');
  await late.context().close();

  // 預覽頁打包時才產生；直接跑原始碼時，分享的是大廳的網址。
  if (new URL(shared.url).pathname.includes('/g/')) problems.push(...await checkPreviews(url));
  return problems;
}
