/**
 * 大廳在每種螢幕上都點得到：主機卡、最近玩過的遊戲、本期特集、遊戲清單，畫面也不能左右滑。
 */
import { DESKTOP, PHONES, openPage, pause } from './kit.mjs';

const PLAYED = JSON.stringify([{ file: 'SuperMarioBros3.nes', at: 1_766_000_000_000 }, { file: 'kof97.zip', at: 1_766_000_000_000 }]);

/** 捲到看得見之後，點它的正中央會不會點到別的東西。 */
function findCovered(page, selector) {
  return page.evaluate((selector) => {
    const problems = [];
    const nodes = [...document.querySelectorAll(selector)].filter((node) => node.getClientRects().length);
    if (!nodes.length) problems.push(`找不到 ${selector}`);
    for (const node of nodes.slice(0, 12)) {
      node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (!hit || !(node.contains(hit) || hit.contains(node))) problems.push(`「${node.textContent.trim().replace(/\s+/g, ' ').slice(0, 20)}」點不到，被 ${hit ? hit.id || hit.className || hit.tagName : '畫面外'} 擋住`);
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) problems.push(`畫面比螢幕寬（${document.documentElement.scrollWidth} > ${innerWidth}）`);
    return problems;
  }, selector);
}

export async function checkLobby({ browser, url, each }) {
  const problems = [];
  await each(Object.entries({ ...PHONES, 電腦: DESKTOP }), async ([screen, size]) => {
    const page = await openPage(browser, url, { size, phone: screen !== '電腦', storage: { 'h5emu.lobby.recents.v1': PLAYED } });
    await pause(800);
    const say = (where, list) => problems.push(...list.map((text) => `${screen}（${size.join('×')}）${where}：${text}`));
    say('首頁', await findCovered(page, '#machine-grid .machine-card'));
    say('最近玩過', await findCovered(page, '.lobby-chip'));
    say('本期特集', await findCovered(page, '.cover-feature, .machine-feature'));
    await page.locator('.cover-feature:visible, .machine-feature:visible').click();
    await pause(500);
    say('特集裡的遊戲', await findCovered(page, '.rom-item'));
    await page.click('#rom-back-btn');
    await page.waitForSelector('.machine-card[data-system="nes"]');
    await page.click('.machine-card[data-system="nes"]');
    await pause(500);
    say('遊戲清單', await findCovered(page, '.rom-item'));
    say('程式', page.crashes);
    await page.context().close();
  });
  return problems;
}
