/**
 * 用真的瀏覽器檢查自架版：npm run test:online（要先 npm run build:online）
 *
 *   --only=together   只跑其中一項
 *   --shots=<資料夾>  順便存下畫面，人工看看好不好看
 *
 * 每一項都有自己的伺服器和玩家，互不影響，所以可以同時跑。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliDecompressSync } from 'node:zlib';
import { difference, gamePicture, openBrowser, pause, PHONES, waitUntil } from './kit.mjs';
import { inLobby, nextVersion, openDevice, openMenu, openServer, party, play, press, signIn } from './online-kit.mjs';

const { values: options } = parseArgs({ options: { only: { type: 'string' }, shots: { type: 'string' }, software: { type: 'boolean' } } });
if (options.shots) mkdirSync(options.shots, { recursive: true });

const BATTLE = '坦克大戰(打坦克，Battle City).zip', KUNIO = '热血格斗中文.nes', GOKU = 'Dragon Ball Z - Super Butouden 2 (Japan) (Rev 1).zip', TENGAI = '天外魔境_零.smc';
const shot = (page, name) => options.shots && page.screenshot({ path: join(options.shots, `${name}.png`) });

/** 記下房主那一邊真的送進遊戲的按鍵：[玩家, 按鍵]。 */
const watchButtons = (page) => page.evaluate(() => {
  const core = window.nes, { setButton } = core;
  window.pressed = new Set();
  core.setButton = (player, button, down) => { if (down) window.pressed.add(`${player}-${button}`); else window.pressed.delete(`${player}-${button}`); setButton.call(core, player, button, down); };
});
const held = (page) => page.evaluate(() => [...window.pressed].sort());

/** 兩個人在同一款遊戲裡對齊好。 */
async function together(server, browser, { system = 'nes', file = KUNIO, guest = {} } = {}) {
  const host = await openDevice(browser), friend = await openDevice(browser, { phone: true, size: PHONES.直拿, ...guest });
  await Promise.all([signIn(host, await server.invite(true), '小明'), signIn(friend, await server.invite(), '小華')]);
  await play(host, system, file);
  await openMenu(host);
  await press(host, '找朋友一起玩');
  const { code } = await waitUntil(async () => { const now = await party(host); return now.code && now; }, 5000);
  await friend.goto(`${server.origin}/?room=${code}`);
  await press(friend, '一起玩');
  await friend.waitForFunction(() => window.h5online.party.sync && window.h5online.party.frame > 60);
  return { host, friend, code };
}

/** 兩邊都沒有錯誤，畫面一直對得起來。 */
/** 在手機手把上按住一顆；type 是 touchEnd 就是放開。 */
async function touch(page, text, type = 'touchStart') {
  page.finger ??= await page.context().newCDPSession(page);
  const box = type === 'touchEnd' ? null : await page.locator('#faces span', { hasText: new RegExp(`^${text}$`) }).boundingBox();
  await page.finger.send('Input.dispatchTouchEvent', { type, touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : [] });
}

async function healthy(pages, problems) {
  for (const [name, page] of Object.entries(pages)) {
    problems.push(...page.errors.map((error) => `${name}：網頁出錯 ${error}`));
    problems.push(...page.warnings.filter((text) => /不一樣|沒有做完|打不開/.test(text)).map((text) => `${name}：${text}`));
  }
}

/** 兩個人一起玩超任：順順地跑，不用中途重新對齊。 */
async function smooth({ server, browser, problems }, file) {
  const { host, friend } = await together(server, browser, { system: 'snes', file });
  await pause(8000);
  const [one, two] = await Promise.all([party(host), party(friend)]);
  if (one.epoch !== 1 || one.frame < 400) problems.push(`沒有順順地跑：第 ${one.epoch} 輪、${one.frame} 格`);
  if (Math.abs(one.frame - two.frame) > 20) problems.push(`兩邊差太多格：${one.frame}、${two.frame}`);
  await shot(friend, `snes-friend-${file.slice(0, 4)}`);
  return healthy({ 房主: host, 朋友: friend }, problems);
}

const CHECKS = {
  together: ['兩個人一起玩', async ({ server, browser, problems }) => {
    const { host, friend } = await together(server, browser);
    await watchButtons(host);
    // 2P 在手機上按著右邊：房主的遊戲裡是 2P 在動。
    const pad = await friend.locator('#dpad-right').boundingBox();
    const finger = await friend.context().newCDPSession(friend), at = [{ x: pad.x + pad.width / 2, y: pad.y + pad.height / 2 }];
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    if (!await waitUntil(async () => (await held(host)).includes('1-7'), 3000)) problems.push(`朋友按著右邊，房主的 2P 沒有反應：${await held(host)}`);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    if (!await waitUntil(async () => !(await held(host)).includes('1-7'), 3000)) problems.push('朋友放開了，房主的 2P 還按著');
    await host.keyboard.down('ArrowLeft');
    if (!await waitUntil(async () => (await held(host)).includes('0-6'), 3000)) problems.push('房主自己的 1P 沒有反應');
    await host.keyboard.up('ArrowLeft');
    await pause(6000);
    const [one, two] = await Promise.all([party(host), party(friend)]);
    if (Math.abs(one.frame - two.frame) > 20) problems.push(`兩邊差太多格：${one.frame}、${two.frame}`);
    if (one.frame < 360) problems.push(`跑得太慢，只跑了 ${one.frame} 格`);
    if (!one.path?.direct) problems.push('同一台電腦卻沒有直接相連');
    await shot(host, 'together-host'); await shot(friend, 'together-friend');
    // 丟表情。
    await friend.locator('.screen-bezel').click({ position: { x: 150, y: 100 } });
    await friend.locator('.online-emoji-bar button').nth(1).click();
    if (!await waitUntil(() => host.locator('.online-emoji').count(), 3000)) problems.push('房主沒看到表情');
    // 朋友打開選單：房主看得到在等誰，關掉就繼續。
    await openMenu(friend); await shot(friend, 'together-menu');
    if (!await waitUntil(async () => (await party(host)).waiting === '小華 按了暫停', 4000)) problems.push(`朋友暫停時，房主看到的是：${(await party(host)).waiting}`);
    await shot(host, 'together-paused');
    await friend.click('.mobile-tools-head-actions [aria-label="關閉功能選單"]');
    const stopped = (await party(host)).frame;
    if (!await waitUntil(async () => (await party(host)).frame > stopped + 60, 5000)) problems.push('朋友關掉選單，遊戲沒有繼續');
    // 朋友離開：房主自己接著玩，朋友的那一局沒有寫進自己的存檔。
    await openMenu(friend); await press(friend, '離開房間');
    if (!await waitUntil(async () => (await party(host)).mode === 'solo', 4000)) problems.push('朋友離開了，房主還在等他');
    if (!await waitUntil(async () => (await party(friend)).code === null, 4000)) problems.push('按了離開房間卻還在房間裡');
    await friend.evaluate(() => window.showRomSelector()); await pause(1000);
    const left = await friend.evaluate(async () => ({ local: Object.keys(localStorage).filter((key) => key.startsWith('emu_')), states: (await indexedDB.databases()).some(({ name }) => name === 'h5-emu-storage') }));
    if (left.local.length) problems.push(`朋友的那一局寫進了自己的存檔：${left.local}`);
    return healthy({ 房主: host, 朋友: friend }, problems);
  }],

  far: ['離很遠、不能直接相連', async ({ server, browser, problems }) => {
    const { host, friend } = await together(server, browser, { system: 'nes', file: BATTLE, guest: { slow: 90 } });
    await pause(4000);
    const before = await party(host); await pause(5000); const after = await party(host), speed = (after.frame - before.frame) / 5;
    if (after.path.direct) problems.push('應該要走伺服器');
    if (after.epoch !== before.epoch) problems.push('中途重新對齊了');
    if (speed < 54) problems.push(`每秒只跑 ${speed} 格`);
    problems.info = `來回 ${after.path.ms} 毫秒，延遲 ${after.delay} 格，每秒 ${speed} 格`;
    return healthy({ 房主: host, 朋友: friend }, problems);
  }],

  snes: ['超任', (site) => smooth(site, GOKU)],
  // 卡帶裡有時鐘：不能一邊照自己的電腦對時，另一邊沒有。
  clock: ['超任，卡帶裡有特殊晶片和時鐘', (site) => smooth(site, TENGAI)],

  arcade: ['街機，換遊戲、觀戰', async ({ server, browser, problems }) => {
    const { host, friend, code } = await together(server, browser, { system: 'arcade', file: 'dino.zip' });
    const viewer = await openDevice(browser, { size: PHONES.橫拿, phone: true });
    await signIn(viewer, await server.invite(), '小美');
    // 從大廳的朋友書架進去看。
    await viewer.locator('.online-chip', { hasText: '小明' }).click();
    await shot(viewer, 'arcade-room-card');
    await press(viewer, '看他玩');
    if (!await viewer.waitForFunction(() => window.h5online.party.replay && window.h5online.party.frame > 200, null, { timeout: 40_000 }).catch(() => null)) problems.push(`觀戰的人看不到：${JSON.stringify(await party(viewer))}`);
    await pause(5000);
    let [one, two, three] = await Promise.all([party(host), party(friend), party(viewer)]);
    if (one.epoch !== 1) problems.push('觀戰的人進來時，不應該重新對齊');
    if (one.frame - three.frame > 60 || Math.abs(one.frame - two.frame) > 20) problems.push(`落後太多：${one.frame}、${two.frame}、${three.frame}`);
    await shot(viewer, 'arcade-viewer');
    // 房主換一款：大家跟著換。
    await host.evaluate(() => window.showRomSelector());
    if (!await waitUntil(async () => (await party(friend)).waiting === '小明 在選下一款…', 5000)) problems.push(`房主在選遊戲時，朋友看到：${(await party(friend)).waiting}`);
    await play(host, 'nes', BATTLE);
    for (const [name, page, mode] of [['朋友', friend, 'sync'], ['觀戰', viewer, 'replay']]) {
      if (!await waitUntil(async () => { const now = await party(page); return now.mode === mode && now.frame > 60; }, 20_000)) problems.push(`換遊戲後${name}沒有跟上：${JSON.stringify(await party(page))}`);
    }
    if ((await party(host)).code !== code) problems.push('換遊戲後房間代碼變了');
    return healthy({ 房主: host, 朋友: friend, 觀戰: viewer }, problems);
  }],

  drop: ['斷線、伺服器重開', async ({ server, browser, problems }) => {
    const { host, friend, code } = await together(server, browser);
    const cut = (page) => page.evaluate(() => window.h5online.party.link.socket.close());
    const running = async (what) => {
      const { frame, epoch } = await party(host);
      if (!await waitUntil(async () => { const [one, two] = await Promise.all([party(host), party(friend)]); return one.mode === 'sync' && two.mode === 'sync' && two.epoch === one.epoch && (one.epoch !== epoch || one.frame > frame + 90) && one.frame > 60 && two.frame > 60; }, 25_000)) problems.push(`${what}之後沒有繼續：${JSON.stringify([await party(host), await party(friend)])}`);
    };
    await cut(friend); await pause(1500); await running('朋友斷線');
    await cut(host); await pause(1500); await running('房主斷線');
    await server.restart(); await running('伺服器重開');
    if ((await party(host)).code !== code) problems.push('伺服器重開後，房間代碼變了，朋友手上的連結就不能用了');
    // 朋友重新整理：回到大廳，房主自己玩；再點連結還進得來。
    await friend.goto(`${server.origin}/?room=${code}`);
    await press(friend, '一起玩').catch(() => problems.push('重新整理後進不來'));
    await running('朋友重新整理');
    return healthy({ 房主: host, 朋友: friend }, problems);
  }],

  pads: ['手機當手把', async ({ server, browser, problems }) => {
    const host = await openDevice(browser), one = await openDevice(browser, { phone: true, size: PHONES.橫拿 }), two = await openDevice(browser, { phone: true, size: PHONES.直拿 });
    await signIn(host, await server.invite(true), '小明');
    await play(host, 'nes', BATTLE);
    await watchButtons(host);
    await openMenu(host); await press(host, '手機當手把');
    await host.waitForSelector('.online-card'); await shot(host, 'pads-card');
    const { pad } = await party(host), joined = async (count) => { if (!await waitUntil(async () => (await party(host)).pads === count, 8000)) problems.push(`第 ${count} 支手把沒有連上`); };
    await one.goto(`${server.origin}/pad.html#${pad}`); await joined(1);
    if (await host.locator('.online-card').count() && !await waitUntil(async () => !await host.locator('.online-card').count(), 3000)) problems.push('手把連上了，掃描的圖還擋著');
    await two.goto(`${server.origin}/pad.html#${pad}`); await joined(2);
    await two.waitForSelector('#player:not([hidden])');
    if (await one.textContent('#player') !== '1P' || await two.textContent('#player') !== '2P') problems.push(`手把分配不對：${await one.textContent('#player')}、${await two.textContent('#player')}`);
    await pause(800); await shot(one, 'pads-one'); await shot(two, 'pads-two');
    const expectKeys = async (what, want) => { if (!await waitUntil(async () => String(await held(host)) === String(want), 2500)) problems.push(`${what}：應該是 [${want}]，實際 [${await held(host)}]`); };
    await touch(one, 'A'); await expectKeys('1P 按 A', ['0-0']);
    await touch(two, 'B'); await expectKeys('2P 再按 B', ['0-0', '1-1']);
    await touch(one, '', 'touchEnd'); await expectKeys('1P 放開', ['1-1']);
    // 2P 直接關掉網頁：按著的鍵要放開。
    await two.close(); await expectKeys('2P 關掉網頁', []);
    await one.click('#player'); await waitUntil(async () => await one.textContent('#player') === '2P', 3000);
    await touch(one, 'START'); await expectKeys('換成 2P 按 START', ['1-3']);
    await touch(one, '', 'touchEnd'); await expectKeys('放開 START', []);
    const state = await waitUntil(async () => { const text = await one.textContent('#state'); return /毫秒/.test(text) && text; }, 5000);
    if (!state) problems.push('手把上沒有顯示延遲');
    problems.info = `手把來回 ${state}`;
    // 換成街機：手把跟著變。
    await host.evaluate(() => window.showRomSelector()); await play(host, 'arcade', 'dino.zip');
    if (!await waitUntil(() => one.locator('#faces span', { hasText: '投幣' }).count(), 8000)) problems.push('換成街機，手把沒有跟著變');
    await shot(one, 'pads-arcade');
    return healthy({ 遊戲: host, 手把: one }, problems);
  }],

  help: ['幫我過這關', async ({ server, browser, problems }) => {
    const stuck = await openDevice(browser), helper = await openDevice(browser, { phone: true, size: PHONES.直拿 });
    await Promise.all([signIn(stuck, await server.invite(true), '小明'), signIn(helper, await server.invite(), '小華')]);
    await play(stuck, 'nes', KUNIO); await pause(2500);
    await openMenu(stuck); await press(stuck, '幫我過這關');
    await stuck.waitForSelector('.online-card'); await shot(stuck, 'help-sent');
    await press(stuck, '繼續玩'); await stuck.evaluate(() => window.showRomSelector());
    await helper.locator('.online-chip', { hasText: '小明 卡關了' }).click(); await pause(400); await shot(helper, 'help-card');
    await press(helper, '幫他過');
    await helper.waitForFunction(() => window.h5online.help.helping); await pause(1500);
    await openMenu(helper); await shot(helper, 'help-menu'); await press(helper, '過了，交給 小明');
    if (!await waitUntil(() => stuck.locator('.online-chip', { hasText: '小華 幫你過了' }).count(), 6000)) problems.push('卡關的人沒看到朋友幫忙過了');
    await shot(stuck, 'help-answer');
    await stuck.locator('.online-chip', { hasText: '小華 幫你過了' }).click(); await press(stuck, '從這裡接著玩');
    await stuck.waitForFunction(() => document.body.classList.contains('game-active') && window.toasts.some((text) => text.includes('幫你過了，接著玩吧')));
    await helper.evaluate(() => window.showRomSelector()); await pause(1500);
    if ((await helper.evaluate(() => Object.keys(localStorage))).some((key) => key.startsWith('emu_'))) problems.push('幫忙的人自己的存檔被動到了');
    if ((await party(helper)).cloud.count) problems.push('朋友的進度被當成自己的存到雲端了');
    return healthy({ 卡關: stuck, 幫忙: helper }, problems);
  }],

  /** 有六款超任遊戲以前是用 Snes9x 跑的；那時候放上雲端的存檔、丟給朋友的求救，換核心以後都還能用。 */
  snes9x: ['以前用 Snes9x 存的', async ({ server, browser, problems }) => {
    const me = await openDevice(browser), friend = await openDevice(browser, { phone: true, size: PHONES.直拿 });
    await Promise.all([signIn(me, await server.invite(true), '小明'), signIn(friend, await server.invite(), '小華')]);
    const samples = JSON.parse(brotliDecompressSync(readFileSync(new URL('./fixtures/old-snes9x-saves.json.br', import.meta.url))).toString('utf8'));
    const { file, states, pictures } = samples['瑪利歐 RPG'], [first, second] = [['0', 0], ['auto', 1]].map(([slot]) => ({ state: Object.entries(states).find(([key]) => key.endsWith(`_${slot}`))[1], picture: Buffer.from(pictures[slot], 'base64') }));
    const slot = Object.keys(states).find((key) => key.endsWith('_0'));
    const looksLike = (page, { picture }) => waitUntil(async () => difference(await gamePicture(page, 1 / 14), picture) < 9, 8000);
    // 同一格存過兩次，都在雲端。
    for (const [i, { state }] of [first, second].entries()) {
      await me.evaluate(async ([key, base64, at]) => { const { cloud, sync } = window.h5online; await cloud.store.write(key, Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)), at); await sync(); }, [slot, state, Date.now() - (2 - i) * 3600_000]);
    }
    await play(me, 'snes', file); await me.keyboard.press('F7');
    if (!await looksLike(me, second)) problems.push('最近存的那一次讀不出來');
    await openMenu(me); await press(me, '以前的進度');
    await me.locator('.online-history button').first().waitFor();
    const history = await me.locator('.online-history button', { hasText: '第 1 格' }).count();
    if (history !== 2) problems.push(`存過兩次，卻列出 ${history} 份`);
    await shot(me, 'snes9x-history');
    await me.locator('.online-history button', { hasText: '第 1 格' }).last().click();
    if (!await looksLike(me, first)) problems.push(`更早的那一次拿不回來：${await me.evaluate(() => window.toasts)}`);
    // 換核心以前丟出來的求救。
    await friend.evaluate(async ([file, base64]) => {
      const about = new TextEncoder().encode(JSON.stringify({ file, core: 'snes9x', picture: 'data:image/webp;base64,AAAA', parent: null })), length = new Uint8Array(4), state = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      new DataView(length.buffer).setUint32(0, about.length);
      const answer = await fetch('/api/moment', { method: 'POST', body: new Blob([length, about, await new Response(new Blob([state]).stream().pipeThrough(new CompressionStream('gzip'))).blob()]) });
      if (!answer.ok) throw new Error(`求救沒有送出去：${answer.status}`);
    }, [file, second.state]);
    await me.evaluate(() => window.showRomSelector());
    await me.locator('.online-chip', { hasText: '小華 卡關了' }).click(); await press(me, '幫他過');
    if (!await me.waitForFunction(() => window.h5online.help.helping, null, { timeout: 15_000 }).catch(() => null) || !await looksLike(me, second)) problems.push(`朋友以前的求救打不開：${await me.evaluate(() => window.toasts)}`);
    return healthy({ 自己: me, 朋友: friend }, problems);
  }],

  others: ['其他主機：GB 觀戰、MD 求救、N64', async ({ server, browser, problems }) => {
    const host = await openDevice(browser), friend = await openDevice(browser, { phone: true, size: PHONES.直拿 });
    await Promise.all([signIn(host, await server.invite(true), '小明'), signIn(friend, await server.invite(), '小華')]);
    const labels = (page) => page.locator('.online-panel button:visible').allTextContents();
    await play(host, 'gb', 'Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2).gb');
    // 沒有開房間：朋友敲門，房主按「好啊」。
    if (!await waitUntil(async () => (await party(friend)).friends.some(({ name, game }) => name === '小明' && game?.system === 'gb'), 5000)) problems.push('朋友看不到房主在玩什麼');
    await friend.locator('.online-chip', { hasText: '小明' }).click();
    if (await friend.locator('.online-card button', { hasText: '一起玩' }).count()) problems.push('GB 只有一個手把，不應該能一起玩');
    await press(friend, '問他能不能看');
    await host.locator('.online-knock').waitFor(); await shot(host, 'others-knock'); await host.locator('.online-knock .resume-banner-go').click();
    if (!await friend.waitForFunction(() => window.h5online.party.replay && window.h5online.party.frame > 240, null, { timeout: 25_000 }).catch(() => null)) problems.push(`GB 觀戰沒有動：${JSON.stringify(await party(friend))}`);
    await shot(friend, 'others-gb');
    await openMenu(friend); await press(friend, '離開房間'); await friend.evaluate(() => window.showRomSelector());
    await openMenu(host); await press(host, '離開房間'); await host.evaluate(() => window.showRomSelector());
    // 同樣是 FC，跑備用核心的就不能連線：選單要說清楚，朋友點了也不會白跑一趟。
    await play(host, 'nes', '勇者鬥惡龍4.zip'); await openMenu(host);
    const spare = await labels(host);
    if (spare.some((text) => /找朋友一起玩|看我玩/.test(text)) || !await host.locator('.online-panel p:visible', { hasText: '這款還不能連線' }).count()) problems.push(`備用核心的選單不對：${spare}`);
    await shot(host, 'others-spare');
    if (!await waitUntil(async () => (await party(friend)).friends.some(({ name, game }) => name === '小明' && game?.alone), 5000)) problems.push('朋友不知道這款不能連線');
    await friend.locator('.online-chip', { hasText: '小明' }).click(); await shot(friend, 'others-spare-friend');
    if (!await friend.locator('.online-card', { hasText: '這款還不能連線' }).count()) problems.push(`朋友看到的卡片不對：${await friend.locator('.online-card').allTextContents()}`);
    await press(friend, '關閉'); await host.evaluate(() => window.showRomSelector());
    // MD：不能連線，但是可以求救。
    await play(host, 'genesis', 'Golden Axe III (Japan).zip'); await pause(2500); await openMenu(host);
    const genesis = await labels(host);
    if (genesis.some((text) => /找朋友一起玩|看我玩/.test(text)) || !genesis.some((text) => text.includes('幫我過這關'))) problems.push(`MD 的選單不對：${genesis}`);
    await press(host, '幫我過這關'); await host.waitForSelector('.online-card'); await shot(host, 'others-md'); await press(host, '繼續玩');
    await friend.locator('.online-chip', { hasText: '小明 卡關了' }).click(); await press(friend, '幫他過');
    if (!await friend.waitForFunction(() => window.h5online.help.helping, null, { timeout: 25_000 }).catch(() => null)) problems.push(`MD 的關卡打不開：${await friend.evaluate(() => window.toasts)}`);
    await host.evaluate(() => window.showRomSelector());
    // 手把也接得到 MD 和 N64：這兩台的核心收按鍵的方式和別台不一樣。
    const phone = await openDevice(browser, { phone: true, size: PHONES.橫拿 }), inputs = () => host.evaluate(() => window.inputs);
    const reaches = async (what, key, want) => {
      await touch(phone, key);
      if (!await waitUntil(async () => (await inputs()).includes(want), 4000)) problems.push(`${what}：手把按 ${key} 沒有送到遊戲（${await inputs()}）`);
      await touch(phone, '', 'touchEnd');
    };
    await play(host, 'genesis', 'Golden Axe III (Japan).zip'); await pause(1500); await openMenu(host); await press(host, '手機當手把'); await host.waitForSelector('.online-card');
    await host.evaluate(() => {
      const { gameManager } = [...document.querySelectorAll('iframe')].map((frame) => frame.contentWindow.EJS_emulator).find(Boolean), { simulateInput } = gameManager;
      window.inputs = [];
      gameManager.simulateInput = (...all) => { window.inputs.push(all.join()); simulateInput.apply(gameManager, all); };
      window.addEventListener('keydown', ({ code }) => window.inputs.push(code), true);
    });
    await phone.goto(`${server.origin}/pad.html#${(await party(host)).pad}`);
    await phone.locator('#faces span', { hasText: /^C$/ }).waitFor(); await pause(300);
    await reaches('MD', 'A', '0,1,1'); await reaches('MD', 'C', '0,8,1'); await reaches('MD', 'START', '0,3,1');
    await shot(phone, 'others-pad-md');
    await host.evaluate(() => window.showRomSelector());
    // N64：沒有即時存檔，只有手把和分享。
    await play(host, 'n64', 'Super Mario 64 (USA).z64');
    await phone.locator('#faces span', { hasText: /^Z$/ }).waitFor(); await pause(300);
    await reaches('N64', 'A', 'ShiftLeft'); await reaches('N64', 'START', 'Enter');
    await shot(phone, 'others-pad-n64');
    await openMenu(host);
    const n64 = await labels(host);
    if (n64.some((text) => /幫我過這關|一起玩|看我玩/.test(text)) || !n64.some((text) => text.includes('手機當手把'))) problems.push(`N64 的選單不對：${n64}`);
    return healthy({ 房主: host, 朋友: friend, 手把: phone }, problems);
  }],

  update: ['換新版、伺服器停了、登出（真的離線功能）', async ({ server, browser, problems }) => {
    const folder = mkdtempSync(join(tmpdir(), 'h5emu-next-'));
    try {
      const player = await openDevice(browser, { workers: 'allow' }), idle = await openDevice(browser, { workers: 'allow', phone: true, size: PHONES.直拿 });
      await Promise.all([signIn(player, await server.invite(true), '小明'), signIn(idle, await server.invite(), '小華')]);
      const ready = (page) => page.waitForFunction(() => navigator.serviceWorker.controller), buildOf = async (page) => (await page.evaluate(() => window.h5online?.party.build).catch(() => '')) ?? '';
      await Promise.all([ready(player), ready(idle)]);
      await play(player, 'nes', KUNIO); await pause(1000);
      // 換新版：在大廳的自己換過去，玩到一半的不打擾，回到大廳才換。
      const marks = async () => Promise.all([player, idle].map((page) => page.evaluate(() => { window.sameVisit = true; }))), stayed = (page) => page.evaluate(() => window.sameVisit === true).catch(() => false);
      await marks();
      const { site, build } = nextVersion(folder);
      await server.restart(site);
      if (!await waitUntil(async () => !await stayed(idle) && await buildOf(idle) === build, 15_000)) problems.push('在大廳的人沒有自己換到新版');
      await inLobby(idle);
      if (!await waitUntil(async () => await buildOf(player) === build, 15_000)) problems.push('玩到一半的人沒有連回來');
      await pause(500);
      if (!await stayed(player)) problems.push('玩到一半被重新整理了');
      await player.evaluate(() => window.showRomSelector());
      if (!await waitUntil(async () => !await stayed(player), 10_000)) problems.push('回到大廳之後沒有換到新版');
      await inLobby(player); await pause(1500); await marks(); await pause(2500);
      if (!await stayed(player) || !await stayed(idle)) problems.push('一直重新整理');
      const mixed = (await player.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name))).filter((name) => /\/assets\/[^/]+\.js$/.test(name) && !name.endsWith('New.js'));
      if (mixed.length) problems.push(`新舊程式混在一起：${mixed}`);
      // 伺服器停了：重新整理還是進得來，玩過的也玩得到，進度也在；開回來之後自己補上。
      await server.stop();
      await player.reload(); await player.waitForSelector('#machine-grid .machine-card');
      await play(player, 'nes', KUNIO); await pause(1500);
      await shot(player, 'update-offline'); await player.evaluate(() => window.showRomSelector());
      if (!await waitUntil(async () => (await party(player)).cloud.error === 'offline', 8000)) problems.push(`伺服器停了，雲端存檔卻說沒事：${JSON.stringify((await party(player)).cloud)}`);
      await server.start();
      if (!await waitUntil(async () => { const { cloud } = await party(player); return cloud.error === '' && !cloud.busy && cloud.count > 0; }, 25_000)) problems.push(`開回來之後沒有補上存檔：${JSON.stringify((await party(player)).cloud)}`);
      // 登出：離線副本不能讓人繼續看得到。
      await idle.locator('.online-me').click(); await press(idle, '登出'); await idle.click('#app-dialog-confirm');
      await idle.waitForSelector('#code'); await idle.reload();
      if (!await idle.locator('#code').count()) problems.push('登出後重新整理，又看得到網站');
    } finally { rmSync(folder, { recursive: true, force: true }); }
    return healthy({}, problems);
  }],

  cloud: ['雲端存檔', async ({ server, browser, problems }) => {
    const first = await openDevice(browser), second = await openDevice(browser, { phone: true, size: PHONES.直拿 });
    await signIn(first, await server.invite(true), '小明');
    await play(first, 'nes', KUNIO); await pause(2500);
    const slot = (page, row, label) => page.locator('.stage-slot:visible').nth(row).locator('button', { hasText: label }).click();
    await openMenu(first); await slot(first, 0, '存檔'); await pause(800);
    const saved = async (count) => { if (!await waitUntil(async () => { const { cloud } = await party(first); return cloud.count >= count && !cloud.busy; }, 12_000)) problems.push(`存檔沒有上雲端：${JSON.stringify((await party(first)).cloud)}`); };
    await saved(1);
    // 過一會兒再存一次：同一格有兩個版本。
    await first.keyboard.press('Escape'); await pause(1500);
    await openMenu(first); await slot(first, 0, '存檔'); await pause(4500);
    await first.evaluate(() => window.showRomSelector()); await pause(500);
    // 另一台裝置用登入碼進來，不用取名字。
    await first.locator('.online-me').click(); await shot(first, 'cloud-account'); await press(first, '在別的裝置接著玩');
    await first.waitForFunction(() => /^\w{4} \w{4}$/.test(document.querySelector('.online-card .invite-title')?.textContent ?? '')); await shot(first, 'cloud-code');
    const code = (await first.textContent('.online-card .invite-title')).replace(' ', '');
    // MD 和 N64 的存檔放在別的地方，也要跟著走。
    const others = { 'snes9x-save-cache:check': [81, 85, 74, 68], 'n64:/mupen64plus/saves/check.eep': [1, 2, 0, 255] };
    await first.evaluate(async (saves) => { for (const [key, bytes] of Object.entries(saves)) await window.h5online.cloud.store.write(key, Uint8Array.from(bytes), 5); await window.h5online.sync(); }, others);
    await second.goto(`${server.origin}/?invite=${code}`); await inLobby(second);
    if ((await second.evaluate(() => window.h5online.party.me.name)) !== '小明') problems.push('另一台裝置登入成別人');
    if (!await waitUntil(async () => (await party(second)).cloud.count >= 4, 10_000)) problems.push(`另一台裝置沒拿到存檔：${JSON.stringify((await party(second)).cloud)}`);
    const got = await second.evaluate(async (keys) => Object.fromEntries(await Promise.all(keys.map(async (key) => [key, [...await window.h5online.cloud.store.read(key) ?? []]]))), Object.keys(others));
    if (JSON.stringify(got) !== JSON.stringify(others)) problems.push(`MD、N64 的存檔沒有跟過來：${JSON.stringify(got)}`);
    await play(second, 'nes', KUNIO); await pause(1200);
    await openMenu(second); await shot(second, 'cloud-menu'); await slot(second, 0, '讀');
    if (!await waitUntil(() => second.evaluate(() => window.toasts.some((text) => text.includes('已讀取'))), 4000)) problems.push(`另一台裝置讀不了存檔：${await second.evaluate(() => window.toasts)}`);
    // 找回以前的進度。
    await openMenu(second); await press(second, '以前的進度');
    if (!await waitUntil(async () => await second.locator('.online-history button').count() >= 3, 8000)) problems.push(`歷史只有 ${await second.locator('.online-history button').count()} 份`);
    await shot(second, 'cloud-history');
    await second.locator('.online-history button', { hasText: '第 1 格' }).last().click();
    if (!await waitUntil(() => second.evaluate(() => window.toasts.some((text) => text.includes('已經回到那時候'))), 5000)) problems.push(`以前的進度讀不了：${await second.evaluate(() => window.toasts)}`);
    // 登出之後什麼都拿不到。
    await first.locator('.online-card button', { hasText: '關閉' }).click(); await first.locator('.online-me').click(); await press(first, '登出'); await first.click('#app-dialog-confirm');
    await first.waitForSelector('#code');
    const status = await first.evaluate(async () => (await fetch(`/roms/${encodeURIComponent('热血格斗中文.nes')}`)).status);
    if (status !== 401) problems.push(`登出後還拿得到遊戲檔：${status}`);
    return healthy({ 第一台: first, 第二台: second }, problems);
  }],
};

const names = Object.keys(CHECKS).filter((key) => !options.only || options.only.split(',').includes(key));
const browser = await openBrowser(options.software);
let failed = false;
const queue = [...names];
await Promise.all(Array.from({ length: 3 }, async () => {
  while (queue.length) {
    const [title, check] = CHECKS[queue.shift()], server = await openServer(), problems = [], started = Date.now();
    // 這一項開的瀏覽器環境做完就收掉，才不會拖慢後面的。
    const contexts = [], own = { newContext: async (settings) => { const context = await browser.newContext(settings); contexts.push(context); return context; } };
    try { await check({ server, browser: own, problems }); } catch (error) { problems.push(String(error.stack ?? error).split('\n').slice(0, 6).join('\n      ')); }
    const noise = server.log.filter((text) => text.includes('[錯誤]'));
    if (noise.length) problems.push(`伺服器出錯：${noise.join('')}`);
    console.log(`${problems.length ? '✗' : '✓'} ${title}（${Math.round((Date.now() - started) / 1000)} 秒）${problems.info ? ` ${problems.info}` : ''}`);
    for (const problem of problems) console.log(`    ${problem}`);
    failed ||= problems.length > 0;
    await Promise.all(contexts.map((context) => context.close()));
    await server.close();
  }
}));
await browser.close();
process.exit(failed ? 1 : 0);
