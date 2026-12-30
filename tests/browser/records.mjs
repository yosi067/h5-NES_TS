/**
 * 滿級紀錄：第一次打開就放進遊戲自己的存檔，說放在哪幾格，而且只放一次。
 * 內容對不對、會不會動到玩家的格子，由 tests/preset-records.test.ts 檢查。
 */
import { PHONES, leaveGame, openPage, sawToast, startGame, waitUntil } from './kit.mjs';

/** 電池存檔在 localStorage，N64 的在核心自己的 IndexedDB。 */
const readBattery = (key) => localStorage.getItem(key);
const readCoreFile = (path) => new Promise((resolve) => {
  const open = indexedDB.open('/mupen64plus');
  open.onerror = () => resolve(null);
  open.onsuccess = () => {
    const read = open.result.transaction('FILE_DATA').objectStore('FILE_DATA').get(path);
    read.onsuccess = () => { open.result.close(); resolve(read.result ? btoa(String.fromCharCode(...new Uint8Array(read.result.contents))) : null); };
  };
});

const GAMES = [
  { system: 'snes', file: '0045 - 超時空之鑰 (繁)(Beta)(Goldegg+Emukim).smc', read: readBattery, key: 'emu_sram_0045 - 超時空之鑰 (繁)(Beta)(Goldegg+Emukim).smc', slots: ['第 2 格', '第 3 格'] },
  { system: 'n64', file: 'Super Mario 64 (USA).z64', read: readCoreFile, key: '/mupen64plus/saves/Super Mario 64 (U) [!].eep', slots: ['MARIO C', 'MARIO D'] },
];

/** 兩份都放過的記號。 */
const GIVEN = 'H5R\x03';

async function checkGame(browser, url, { system, file, read, key, slots }) {
  const page = await openPage(browser, url, { size: PHONES.直拿, phone: true });
  try {
    await startGame(page, { system, file });
    if (!await sawToast(page, `滿級紀錄放好了：${slots[0]}`)) return '第一次打開沒有放滿級紀錄';
    const placed = await waitUntil(async () => Buffer.from(await page.evaluate(read, key) ?? '', 'base64').includes(GIVEN), 5000);
    if (!placed) return '說放好了，存檔裡卻沒有';
    await leaveGame(page);
    await startGame(page, { system, file });
    await page.waitForTimeout(1500);
    const times = await page.evaluate(() => window.toasts.filter((text) => text.includes('滿級紀錄')).length);
    return times === 1 ? '' : `又放了一次（共 ${times} 次）`;
  } finally {
    await page.context().close();
  }
}

export async function checkRecords({ browser, url, each }) {
  const problems = [];
  await each(GAMES, async (game) => {
    const problem = await checkGame(browser, url, game).catch((error) => String(error).slice(0, 200));
    if (problem) problems.push(`${game.file}：${problem}`);
  });
  return problems;
}
