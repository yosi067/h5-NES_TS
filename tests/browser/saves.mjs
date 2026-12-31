/**
 * 存檔不會不見。
 *
 * 舊存檔讀得到：fixtures/old-saves.json.br 是 2026 年 12 月從公開網站存下來的真實存檔，
 * 每台主機一份。放回玩家瀏覽器原本的位置，用畫面上的按鈕讀，畫面要和當初存檔時一樣。
 * 這個檔案不可以用新版重做：它代表玩家手機裡已經有的東西。
 *
 * 另外檢查三件容易弄丟進度的事：換手機（備份、還原）、瀏覽器的小空間滿了，
 * 還有以前用備用核心跑的六款超任、十六款 FC 遊戲（fixtures/old-snes9x-saves.json.br、old-fceumm-saves.json.br，
 * 換核心之前從公開網站存下來的，一樣不可以重做）。
 */
import { readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { PHONES, contrast, gamePicture, leaveGame, likeness, openPage, pause, sawToast, startGame, waitUntil } from './kit.mjs';

const readSamples = (name) => JSON.parse(brotliDecompressSync(readFileSync(new URL(`./fixtures/${name}.json.br`, import.meta.url))).toString('utf8'));
const OLD_SAVES = readSamples('old-saves');
const OLD_CORE_SAVES = [['snes', 'old-snes9x-saves'], ['nes', 'old-fceumm-saves']].flatMap(([system, file]) => Object.entries(readSamples(file)).map(([name, save]) => ({ name, system, ...save })));

/** 多像才算同一個畫面：小東西會動、分數會跳，不會完全一樣。真的同一刻量到的都在 0.79 以上，標題和遊戲中在 0.6 以下。 */
const SAME_SCENE = 0.7;

/** 備用核心畫的畫面比較扁，上下各有這麼高的黑邊；自製核心填滿。 */
const OLD_CORE_BARS = { snes: 1 / 14, nes: 1 / 16 };

const BUTTONS = {
  nes: ['#mobile-save-state', '#mobile-load-state'],
  gb: ['#mobile-save-state', '#mobile-load-state'],
  gg: ['#mobile-save-state', '#mobile-load-state'],
  snes: ['#snes-mobile-save', '#snes-mobile-load'],
  genesis: ['#snes-mobile-save', '#snes-mobile-load'],
  arcade: ['#arcade-mobile-save', '#arcade-mobile-load'],
};

/** 放大容量存檔的地方；和 src/storage/binary-state-store.ts 用同一個。 */
function putBinary(page, key, base64) {
  return page.evaluate(([key, base64]) => new Promise((resolve, reject) => {
    const open = indexedDB.open('h5-emu-storage', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('binary-states');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const work = open.result.transaction('binary-states', 'readwrite');
      work.objectStore('binary-states').put(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)).buffer, key);
      work.oncomplete = () => { open.result.close(); resolve(); };
      work.onerror = () => reject(work.error);
    };
  }), [key, base64]);
}

/** 備用核心自己的檔案（Emscripten 的 IDBFS）。 */
function putCoreFiles(page, files) {
  return page.evaluate((files) => new Promise((resolve, reject) => {
    const open = indexedDB.open('/data/saves', 21);
    open.onupgradeneeded = () => open.result.createObjectStore('FILE_DATA').createIndex('timestamp', 'timestamp');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const work = open.result.transaction('FILE_DATA', 'readwrite'), store = work.objectStore('FILE_DATA');
      for (const [path, base64] of Object.entries(files)) store.put({ timestamp: new Date(), mode: 0o100666, contents: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)) }, path);
      work.oncomplete = () => { open.result.close(); resolve(); };
      work.onerror = () => reject(work.error);
    };
  }), files);
}

function getBinary(page, key) {
  return page.evaluate((key) => new Promise((resolve, reject) => {
    const open = indexedDB.open('h5-emu-storage', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const read = open.result.transaction('binary-states').objectStore('binary-states').get(key);
      read.onerror = () => reject(read.error);
      read.onsuccess = () => {
        open.result.close();
        let text = '';
        for (const byte of new Uint8Array(read.result?.buffer ?? read.result ?? [])) text += String.fromCharCode(byte);
        resolve(btoa(text));
      };
    };
  }), key);
}

/** 按一下讀檔鈕，等畫面變成存檔時的樣子。 */
async function loads(page, button, picture, bars) {
  await page.click(button);
  return waitUntil(async () => likeness(await gamePicture(page, bars), picture) > SAME_SCENE, 10_000);
}

async function checkState(page, save) {
  const [saveButton, loadButton] = BUTTONS[save.system], picture = Buffer.from(save.picture, 'base64');
  const bars = save.key.startsWith('emu_savestate_snes9x_') ? OLD_CORE_BARS[save.system] : 0;
  await startGame(page, save);
  await waitUntil(async () => contrast(await gamePicture(page)) > 5, 15_000);
  if (likeness(await gamePicture(page, bars), picture) > SAME_SCENE) return '還沒讀檔，畫面就和存檔時一樣，這份樣本驗不出東西';
  if (!await loads(page, loadButton, picture, bars)) return '舊存檔讀不出來';
  if (save.where === 'localStorage' && await page.evaluate((key) => localStorage.getItem(key), save.key) !== save.data) return '只是讀檔，舊存檔卻被改掉了';
  // 用這一版再存一次，重新整理後還要讀得到。
  await page.click(saveButton);
  await pause(1500);
  await page.reload();
  await page.waitForSelector('#machine-grid .machine-card');
  await startGame(page, save);
  await waitUntil(async () => contrast(await gamePicture(page)) > 5, 15_000);
  return await loads(page, loadButton, picture, bars) ? '' : '這一版自己存的檔讀不出來';
}

/** 玩家的進度還剩幾個位元組。 */
function progressIn(save, data) {
  const before = Buffer.from(save.data, 'base64'), after = Buffer.from(data ?? '', 'base64');
  return save.progress.filter((i) => before[i] === after[i]).length;
}

/** 遊戲自己的電池存檔：開機再離開，玩家的進度（progress：沒有存檔時不會出現的位元組）都要還在。 */
async function checkBattery(page, save) {
  await startGame(page, save);
  await pause(4000);
  await leaveGame(page);
  const now = await waitUntil(() => page.evaluate((key) => localStorage.getItem(key), save.key), 5000);
  if (!now) return '電池存檔不見了';
  const kept = progressIn(save, now);
  return kept === save.progress.length ? '' : `電池存檔的進度沒有接上（${save.progress.length} 個位元組只剩 ${kept} 個）`;
}

/**
 * 換手機：在舊手機的遊戲裡存檔後馬上備份，到新手機打開同一款遊戲、還原、離開。
 * 離開遊戲時會寫自動存檔和電池存檔，不能把剛還原的蓋掉。
 */
async function checkMove({ browser, url }, save) {
  const phone = { size: PHONES.直拿, phone: true };
  const oldPhone = await openPage(browser, url, phone);
  await startGame(oldPhone, save);
  await pause(3000);
  // 等於玩家剛在遊戲裡存檔，還沒等到每 30 秒一次的寫入。
  await oldPhone.evaluate((data) => window.nes.importSram(data), save.data);
  await oldPhone.click('.mobile-tools-trigger');
  const [file] = await Promise.all([oldPhone.waitForEvent('download'), oldPhone.locator('button:visible', { hasText: '備份存檔' }).click()]);
  const backup = readFileSync(await file.path());
  await oldPhone.context().close();
  const packed = JSON.parse(backup);
  if (progressIn(save, packed.localStorage[save.key]) < save.progress.length) return '剛在遊戲裡存的檔，備份檔裡沒有';

  const newPhone = await openPage(browser, url, phone);
  await startGame(newPhone, save);
  await pause(3000);
  await newPhone.click('.mobile-tools-trigger');
  await newPhone.locator('.mobile-tools-body input[type=file]').setInputFiles({ name: 'saves.json', mimeType: 'application/json', buffer: backup });
  await newPhone.click('#app-dialog-confirm');
  if (!await sawToast(newPhone, '已還原')) return '按了還原，沒有出現完成的訊息';
  if (await newPhone.evaluate(() => document.body.classList.contains('game-active'))) await leaveGame(newPhone);
  await pause(1000);
  const battery = await newPhone.evaluate((key) => localStorage.getItem(key), save.key), auto = Object.keys(packed.binaryStates).find((key) => key.endsWith('_auto'));
  const kept = await getBinary(newPhone, auto) === packed.binaryStates[auto];
  await newPhone.context().close();
  if (progressIn(save, battery) < save.progress.length) return '還原的電池存檔，離開遊戲後被蓋掉了';
  return kept ? '' : '還原的自動存檔，離開遊戲後被蓋掉了';
}

/** 瀏覽器的小空間滿了：備用核心的電池存檔要讀到最新的進度，不能退回以前那一份。 */
async function checkFullSpace({ browser, url }) {
  const page = await openPage(browser, url, { size: PHONES.直拿, phone: true }), game = { system: 'genesis', file: '30d2.zip' };
  const inCore = async (work, value) => {
    const frame = await waitUntil(async () => {
      for (const frame of page.frames()) if (frame !== page.mainFrame() && await frame.evaluate(() => Boolean(window.EJS_emulator?.gameManager?.FS)).catch(() => false)) return frame;
      return null;
    }, 20_000);
    if (!frame) throw new Error('這款遊戲沒有用備用核心開起來');
    return frame.evaluate(work, value);
  };
  /** 電池存檔寫成同一個數字，等於玩家存了一次檔。 */
  const save = (value) => inCore((value) => {
    const { gameManager } = window.EJS_emulator, path = gameManager.getSaveFilePath();
    gameManager.saveSaveFiles();
    gameManager.FS.writeFile(path, new Uint8Array(8192).fill(value));
    gameManager.loadSaveFiles();
  }, value).then(() => pause(1500)); // 核心要過幾格才收下；機器忙的時候馬上離開，會被舊的蓋掉
  await startGame(page, game);
  await save(1);
  await leaveGame(page);
  await pause(1000);
  await page.evaluate(() => {
    let count = 0;
    for (const size of [200_000, 20_000, 2000, 200, 20, 2]) {
      try { for (;;) localStorage.setItem(`fill-${count++}`, 'x'.repeat(size)); } catch { /* 這個大小放不下了，換小一點的 */ }
    }
  });
  await startGame(page, game);
  // 數字變長，小空間就放不下新的這一份。
  await save(100);
  await leaveGame(page);
  await pause(1000);
  await startGame(page, game);
  const answer = await inCore(() => { const { gameManager } = window.EJS_emulator; gameManager.saveSaveFiles(); return gameManager.FS.readFile(gameManager.getSaveFilePath())[256]; });
  await page.context().close();
  return answer === 100 ? '' : `小空間滿了之後，遊戲讀到的是舊進度（${answer}）`;
}

/** 遊戲裡存的進度：以前的電池存檔，換過來要在自製核心那一份的最前面。FC 只有 512 位元組的，用到的是後面那一半。 */
function oldBattery(save) {
  const [, file] = Object.entries(save.files).find(([path]) => path.endsWith('.srm')) ?? [], bytes = Buffer.from(file ?? '', 'base64');
  return bytes.length === 512 ? bytes.subarray(256) : bytes;
}

/**
 * 以前用備用核心跑的遊戲：玩家什麼都不用做，換核心以後照樣接得上。
 * 自動存檔、即時存檔、遊戲內的電池存檔都要過來，舊的留在原位；再開一次不會又被舊的蓋掉。
 */
async function checkOldCore({ browser, url }, save) {
  const page = await openPage(browser, url, { storage: save.local }), problems = [], game = { system: save.system, file: save.file };
  for (const [key, data] of Object.entries(save.states)) await putBinary(page, key, data);
  await putCoreFiles(page, save.files);
  const battery = oldBattery(save);
  /** 電池存檔裡有內容的位元組，換過來之後不見幾成；遊戲一開就可能改掉一兩個。 */
  const lost = async () => { const now = Buffer.from(await page.evaluate(() => window.nes.exportSram()), 'base64'); return battery.filter((byte, i) => byte && byte !== now[i]).length / battery.filter(Boolean).length; };
  await startGame(page, game);
  if (await page.locator('#snes9x-screen').count()) return '還在用備用核心';
  if (battery.length && await lost() > 0.05) problems.push('遊戲內的存檔沒有過來');
  for (const [slot, picture] of Object.entries(save.pictures)) {
    const key = slot === 'auto' ? null : slot === '0' ? 'F7' : `Control+${slot}`;
    if (!key) await page.click('.resume-banner-go', { timeout: 10_000 }).catch(() => undefined);
    const seen = await waitUntil(async () => {
      // 敵人滿場飛的遊戲，晚一點看就不像了，所以每看一次就重讀一次
      if (key) await page.keyboard.press(key);
      return likeness(await gamePicture(page, OLD_CORE_BARS[save.system]), Buffer.from(picture, 'base64')) > SAME_SCENE;
    }, 8000);
    if (!seen) problems.push(key ? `第 ${Number(slot) + 1} 格讀不出來` : '離開時的進度接不上');
  }
  for (const [key, data] of Object.entries(save.states)) if (await getBinary(page, key) !== data) problems.push(`舊存檔被改掉了：${key}`);
  const local = await page.evaluate(() => ({ ...localStorage }));
  for (const [key, data] of Object.entries(save.local)) {
    const same = key.startsWith('snes9x-save-cache:') ? JSON.stringify(JSON.parse(local[key]).save) === JSON.stringify(JSON.parse(data).save) : key.startsWith('h5emu.') || local[key] === data;
    if (!same) problems.push(`舊存檔被改掉了：${key}`);
  }

  // 接著玩、在遊戲裡存檔、離開；再開一次，要是剛剛的進度。
  await page.evaluate(() => { const data = atob(window.nes.exportSram()); if (data) window.nes.importSram(btoa(`\x5A${data.slice(1)}`)); });
  await leaveGame(page);
  const [, own] = await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith('emu_sram_')) ?? []);
  await startGame(page, game);
  if (own && await page.evaluate(() => atob(window.nes.exportSram()).charCodeAt(0)) !== 0x5A) problems.push('再開一次，新的進度被舊的蓋掉了');
  problems.push(...page.crashes.map((crash) => `程式出錯 ${crash}`));
  await page.context().close();
  return problems.join('；');
}

/** 舊網站留下的一份存檔，放在它原本的位置。 */
async function checkOld({ browser, url }, save) {
  const inLocalStorage = save.where === 'localStorage';
  const page = await openPage(browser, url, { size: PHONES.直拿, phone: true, storage: inLocalStorage ? { [save.key]: save.data } : {} });
  if (!inLocalStorage) await putBinary(page, save.key, save.data);
  const problem = await (save.kind === 'battery' ? checkBattery : checkState)(page, save);
  const crashes = page.crashes.map((crash) => `程式出錯 ${crash}`);
  await page.context().close();
  return [problem, ...crashes].filter(Boolean).join('；');
}

export async function checkSaves({ browser, url, each }) {
  const site = { browser, url }, old = Object.entries(OLD_SAVES), problems = [];
  const jobs = [
    ['小空間滿了', () => checkFullSpace(site)],
    ...old.filter(([, save]) => save.kind === 'battery').map(([name, save]) => [`換手機 ${name}`, () => checkMove(site, save)]),
    ...old.map(([name, save]) => [`${name}（${save.file}）`, () => checkOld(site, save)]),
    ...OLD_CORE_SAVES.map((save) => [`備用核心換過來 ${save.name}`, () => checkOldCore(site, save)]),
  ];
  await each(jobs, async ([name, run]) => {
    const problem = await run().catch((error) => `檢查時出錯 ${error.message}`);
    if (problem) problems.push(`${name}：${problem}`);
  });
  return problems;
}
