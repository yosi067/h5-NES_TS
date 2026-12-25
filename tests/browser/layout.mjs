/**
 * 手把按鈕的位置：每種手把在各種螢幕上都要和 layout-baseline.json 記下的一樣，
 * 而且沒有被別的東西蓋住。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { GAMES, PHONES, openPage, pause, startGame, waitUntil } from './kit.mjs';

const BASELINE = new URL('./layout-baseline.json', import.meta.url);

/** 寬度或位置跟著文字走，換一種字型就會變。 */
const FOLLOWS_TEXT = ['game-home-link', '開啟功能選單', '指令'];

/**
 * 最多可以差幾個像素。和記錄標準的電腦同一種系統時，幾乎一點都不能動；
 * GitHub 用的是 Linux，沒有中文字型，中文會變成比較窄的方框。
 */
function tolerance(label, sameSystem) {
  if (sameSystem) return 1;
  return FOLLOWS_TEXT.includes(label) ? 24 : 8;
}

/** 畫面上每個按得到的東西：位置，以及點它的正中央會不會點到別的東西。 */
function readControls(page) {
  return page.evaluate(() => {
    const names = {};
    const result = {};
    for (const node of document.querySelectorAll('#virtual-controller button, #virtual-controller .dpad, #virtual-controller .n64-stick, #virtual-controller .n64-dpad-mini, #virtual-controller .arcade-stick, #game-home-link, .mobile-tools-trigger, .screen-bezel')) {
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(node).visibility === 'hidden') continue;
      const label = node.matches('.screen-bezel') ? '遊戲畫面' : node.id || node.getAttribute('aria-label') || node.textContent.trim() || node.classList[0];
      names[label] = (names[label] ?? 0) + 1;
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      result[names[label] > 1 ? `${label}#${names[label]}` : label] = {
        box: [box.x, box.y, box.width, box.height].map(Math.round),
        // 手把自己的按鍵彼此怎麼排由記下的位置決定；這裡只抓蓋在手把上面的東西。
        coveredBy: !hit || node.contains(hit) || hit.closest('#gameboy-shell') ? '' : hit.id || hit.className,
      };
    }
    return result;
  });
}

/** 記新標準之前，等版面整整一秒都沒有再動。 */
async function settledControls(page) {
  let before = '', still = 0;
  for (let i = 0; i < 50; i++) {
    await pause(200);
    const controls = await readControls(page), now = JSON.stringify(controls);
    still = now === before ? still + 1 : 0;
    if (still === 5) return controls;
    before = now;
  }
  throw new Error('按鈕的位置一直在動');
}

/** 和標準不一樣的地方。 */
function compare(controls, wanted, sameSystem) {
  const problems = [];
  for (const label of new Set([...Object.keys(wanted), ...Object.keys(controls)])) {
    const now = controls[label], then = wanted[label];
    if (!now) problems.push(`「${label}」不見了`);
    else if (!then) problems.push(`多了「${label}」`);
    else if (now.box.some((value, i) => Math.abs(value - then[i]) > tolerance(label, sameSystem))) problems.push(`「${label}」從 ${then.join(',')} 變成 ${now.box.join(',')}`);
    if (now?.coveredBy) problems.push(`「${label}」被 ${now.coveredBy} 蓋住`);
  }
  return problems;
}

export async function checkLayout({ browser, url, update, each }) {
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : { controls: {} };
  const measured = {};
  const problems = [];
  await each(Object.entries(GAMES), async ([name, game]) => {
    const page = await openPage(browser, url, { size: PHONES.直拿, phone: true });
    await startGame(page, game);
    measured[name] = {};
    for (const [screen, [width, height]] of Object.entries(PHONES)) {
      await page.setViewportSize({ width, height });
      if (update) {
        const controls = await settledControls(page);
        measured[name][screen] = Object.fromEntries(Object.entries(controls).map(([label, { box }]) => [label, box]));
        continue;
      }
      // 轉螢幕之後版面要一下子才排好，所以量到一樣為止；一直不一樣才算有問題。
      let wrong = [];
      await waitUntil(async () => {
        wrong = compare(await readControls(page), baseline.controls[name]?.[screen] ?? {}, baseline.system === process.platform);
        return !wrong.length;
      }, 20_000);
      problems.push(...wrong.map((text) => `${name}・${screen}（${width}×${height}）：${text}`));
    }
    problems.push(...page.crashes.map((crash) => `${name}：程式出錯 ${crash}`));
    await page.context().close();
  });
  if (update) {
    // 一種螢幕寫一行，改版時看得出是哪裡動了。
    const lines = Object.keys(GAMES).map((name) => `    ${JSON.stringify(name)}: {\n${Object.entries(measured[name]).map(([screen, boxes]) => `      ${JSON.stringify(screen)}: ${JSON.stringify(boxes)}`).join(',\n')}\n    }`);
    writeFileSync(BASELINE, `{\n  "system": ${JSON.stringify(process.platform)},\n  "controls": {\n${lines.join(',\n')}\n  }\n}\n`);
  }
  return problems;
}
