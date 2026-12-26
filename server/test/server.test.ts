import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Accounts, Throttle } from '../src/accounts.ts';
import { openDatabase } from '../src/db.ts';
import { type Kit, type Player, start } from './kit.ts';

let kit: Kit;
before(async () => { kit = await start(); });
after(() => kit.stop());

const sha = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const post = (body: object): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

describe('沒登入的人', () => {
  test('網頁給登入頁，其他檔案只說不行；都不轉址，也不能回 200', async () => {
    const guest = kit.guest();
    for (const path of ['/', '/index.html', '/g/abc/', '/assets/main-AbCdEf12.js', '/roms.json', `/roms/${encodeURIComponent('雪人+兄弟.zip')}?v=aaaa`, '/api/me', '/api/saves', '/api/moments']) {
      const response = await guest.fetch(path);
      assert.equal(response.status, 401, path);
      assert.equal(response.headers.get('cache-control'), 'no-store', path);
      const text = await response.text();
      assert.ok(!/大廳|main|game|雪人/.test(text), path);
    }
    assert.match(await (await guest.fetch('/', { headers: { accept: 'text/html' } })).text(), /請輸入代碼/);
  });

  test('手把頁和它用到的檔案、圖示、sw.js 拿得到', async () => {
    for (const path of ['/pad.html', '/assets/pad-AbCdEf12.js', '/assets/icons/icon.png', '/sw.js', '/api/health']) assert.equal((await kit.guest().fetch(path)).status, 200, path);
  });

  test('搜尋引擎和 Cloudflare 都不能留', async () => {
    const { headers } = await kit.guest().fetch('/');
    assert.match(headers.get('x-robots-tag')!, /noindex/);
    assert.equal(headers.get('cloudflare-cdn-cache-control'), 'no-store');
  });

  test('網頁不准中途被改：Cloudflare 會自己塞流量統計的程式', async () => {
    for (const path of ['/', '/pad.html']) assert.match((await kit.guest().fetch(path, { headers: { accept: 'text/html' } })).headers.get('cache-control')!, /no-transform/, path);
  });
});

describe('進站', () => {
  test('邀請碼只能用一次，還要取一個沒人用的名字', async () => {
    const code = kit.app.accounts.invite(), guest = kit.guest();
    const tryIt = async (body: object) => { const response = await guest.fetch('/api/login', post(body)); return { status: response.status, ...await response.json() as object }; };
    assert.deepEqual(await tryIt({ code: 'XXXXXXXXXX' }), { status: 400, why: 'code' });
    assert.deepEqual(await tryIt({ code }), { status: 400, why: 'name' });
    assert.deepEqual(await tryIt({ code, name: '這個名字真的太長太長太長了' }), { status: 400, why: 'name' });
    // 小寫、中間有空格也認得。
    const response = await guest.fetch('/api/login', post({ code: ` ${code.slice(0, 5).toLowerCase()} ${code.slice(5)}`, name: ' 小明 ' }));
    assert.equal(response.status, 200);
    assert.equal((await response.json() as any).me.name, '小明');
    const cookie = response.headers.getSetCookie()[0]!;
    assert.match(cookie, /HttpOnly; SameSite=Lax/);
    assert.deepEqual(await tryIt({ code, name: '小華' }), { status: 400, why: 'code' });
    assert.deepEqual(await tryIt({ code: kit.app.accounts.invite(), name: '小明' }), { status: 400, why: 'taken' });
    const player = kit.guest({ cookie: cookie.split(';')[0]! });
    assert.match(await (await player.fetch('/')).text(), /大廳/);
    assert.equal((await player.fetch('/api/logout', post({}))).status, 200);
    assert.equal((await player.fetch('/')).status, 401);
  });

  test('用登入碼多登入一台，兩台是同一個人；舊的登入碼作廢', async () => {
    const phone = await kit.join('阿德');
    const ask = async () => (await (await phone.fetch('/api/device-code', post({}))).json() as any).code as string;
    const old = await ask(), code = await ask();
    assert.equal((await kit.guest().fetch('/api/login', post({ code: old }))).status, 400);
    const response = await kit.guest().fetch('/api/login', post({ code }));
    assert.equal((await response.json() as any).me.name, '阿德');
  });

  test('只有管理員能邀請人', async () => {
    const boss = await kit.join('站長', true), friend = await kit.join('路人');
    assert.equal((await friend.fetch('/api/invite', post({}))).status, 403);
    const { code } = await (await boss.fetch('/api/invite', post({}))).json() as any;
    assert.equal((await kit.guest().fetch('/api/login', post({ code, name: '新人' }))).status, 200);
  });

  test('進不來的人拿新的登入連結回來；被請出去的人馬上斷線，存檔還在', async () => {
    const player = await kit.join('小迷糊'), line = await player.connect();
    await line.next('hi');
    assert.ok(kit.app.accounts.people().some(({ name, seen }) => name === '小迷糊' && seen));
    assert.equal(kit.app.accounts.wayBack('沒這個人'), null);
    assert.equal(kit.app.accounts.signOut('沒這個人'), false);
    kit.app.rooms.beat();
    await line.next('echo', 200).catch(() => undefined);
    assert.equal(line.closed, null);
    assert.equal(kit.app.accounts.signOut('小迷糊'), true);
    kit.app.rooms.beat();
    await assert.rejects(line.next('never', 1000), /連線已關閉/);
    assert.equal((await player.fetch('/api/me')).status, 401);
    const response = await kit.guest().fetch('/api/login', post({ code: kit.app.accounts.wayBack('小迷糊') }));
    assert.equal((await response.json() as any).me.name, '小迷糊');
  });

  test('別的網站不能借用玩家的登入', async () => {
    const player = await kit.join('小心');
    assert.equal((await player.fetch('/api/logout', { ...post({}), headers: { origin: 'https://evil.test' } })).status, 403);
    assert.equal((await player.fetch('/api/me')).status, 200);
  });

  test('代碼會過期，一直猜會被擋', () => {
    let now = 1_000_000;
    const accounts = new Accounts(openDatabase(':memory:'), () => now), throttle = new Throttle(() => now);
    const code = accounts.invite();
    now += 8 * 86_400_000;
    assert.deepEqual(accounts.enter(code, '晚來'), { ok: false, why: 'code' });
    for (let i = 0; i < 10; i++) { assert.equal(throttle.blocked('1.1.1.1'), false); throttle.miss('1.1.1.1'); }
    assert.equal(throttle.blocked('1.1.1.1'), true);
    assert.equal(throttle.blocked('2.2.2.2'), false);
    now += 601_000;
    assert.equal(throttle.blocked('1.1.1.1'), false);
  });

  test('半年沒來要重新登入，常來就一直有效', () => {
    let now = 1_000_000;
    const accounts = new Accounts(openDatabase(':memory:'), () => now), entry = accounts.enter(accounts.invite(), '常客');
    assert.ok(entry.ok);
    for (let i = 0; i < 5; i++) { now += 100 * 86_400_000; assert.equal(accounts.who(entry.token)?.name, '常客'); }
    now += 181 * 86_400_000;
    assert.equal(accounts.who(entry.token), null);
  });
});

describe('網站檔案', () => {
  let player: Player;
  before(async () => { player = await kit.join('看檔案'); });

  test('遊戲：版本對得上才能一直留著；不在清單上的拿不到', async () => {
    const url = `/roms/${encodeURIComponent('雪人+兄弟.zip')}`;
    const right = await player.fetch(`${url}?v=aaaa`);
    assert.equal(await right.text(), 'game');
    assert.equal(right.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal((await player.fetch(`${url}?v=old`)).headers.get('cache-control'), 'private, no-cache');
    assert.equal((await player.fetch('/roms/unlisted.zip')).status, 404);
    assert.equal((await player.fetch(`/roms/${encodeURIComponent('../data/emu.db')}`)).status, 404);
  });

  test('不能走出網站資料夾，也看不到隱藏檔和原始碼對照', async () => {
    for (const path of ['/%2e%2e/data/emu.db', '/..%2fdata%2femu.db', '/.hidden/secret', '/assets/main-AbCdEf12.js.map', '/assets/main-AbCdEf12.js.br', '/nope.js', '/%00']) assert.ok([400, 404].includes((await player.fetch(path)).status), path);
  });

  test('有壓縮好的就給壓縮的；沒變就回 304', async () => {
    const plain = await player.fetch('/assets/main-AbCdEf12.js', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(await plain.text(), 'main');
    assert.match(plain.headers.get('cache-control')!, /immutable/);
    const first = await player.fetch('/', { headers: { 'accept-encoding': 'identity' } }), tag = first.headers.get('etag')!;
    assert.equal(first.headers.get('cache-control'), 'private, no-cache, no-transform');
    assert.equal((await player.fetch('/', { headers: { 'accept-encoding': 'identity', 'if-none-match': `W/${tag}` } })).status, 304);
  });
});

describe('雲端存檔', () => {
  const KEY = 'emu_savestate_nes_雪人兄弟_0';
  const put = (player: Player, content: string, at: number, key = KEY, hash = sha(content)) =>
    player.fetch(`/api/saves/data?${new URLSearchParams({ key, at: String(at), hash })}`, { method: 'PUT', body: new Uint8Array(gzipSync(content)) });

  test('存上去、列出來、拿回來，內容一個位元組都不差', async () => {
    const player = await kit.join('存檔'), now = Date.now();
    assert.equal((await put(player, 'NES-SAVE-1:第一份', now - 5000)).status, 200);
    const { saves } = await (await player.fetch('/api/saves')).json() as any;
    assert.equal(saves.length, 1);
    assert.deepEqual([saves[0].key, saves[0].at, saves[0].hash], [KEY, now - 5000, sha('NES-SAVE-1:第一份')]);
    assert.equal(await (await player.fetch(`/api/saves/data?id=${saves[0].id}`)).text(), 'NES-SAVE-1:第一份');
  });

  test('存了新的，同一個人的其他裝置會知道', async () => {
    const player = await kit.join('兩台'), line = await player.connect();
    await line.next('hi');
    await put(player, '新進度', Date.now());
    assert.deepEqual(await line.next('saves'), { t: 'saves' });
    line.send({ t: 'echo', at: 5 });
    assert.deepEqual(await line.next('echo'), { t: 'echo', at: 5 });
  });

  test('比較舊的不會蓋掉新的，但找得回來；只留最近 8 份', async () => {
    const player = await kit.join('歷史'), now = Date.now();
    await put(player, '新的', now);
    const late = await (await put(player, '舊的', now - 60_000)).json() as any;
    assert.equal(late.current.hash, sha('新的'));
    for (let i = 1; i <= 9; i++) await put(player, `第 ${i} 份`, now + i);
    const { saves } = await (await player.fetch(`/api/saves/history?key=${encodeURIComponent(KEY)}`)).json() as any;
    assert.equal(saves.length, 8);
    assert.equal(saves[0].hash, sha('第 9 份'));
    assert.ok(!saves.some((item: any) => item.hash === sha('舊的')));
  });

  test('同樣的內容不重複存；時鐘快太多的裝置不會一直排第一', async () => {
    const player = await kit.join('時鐘'), now = Date.now();
    await put(player, '甲', now - 1000);
    assert.equal((await (await put(player, '甲', now)).json() as any).stored, false);
    const early = await (await put(player, '明年', now + 365 * 86_400_000)).json() as any;
    assert.ok(early.current.at < Date.now() + 6 * 60_000);
  });

  test('壞掉的、不是存檔的、別人的，都不行', async () => {
    const mine = await kit.join('甲方'), other = await kit.join('乙方'), now = Date.now();
    assert.equal((await put(mine, '內容', now, KEY, sha('別的'))).status, 400);
    assert.equal((await put(mine, '內容', now, 'h5emu.access.v1')).status, 400);
    assert.equal((await mine.fetch(`/api/saves/data?${new URLSearchParams({ key: KEY, at: String(now), hash: sha('') })}`, { method: 'PUT', body: '' })).status, 400);
    const bomb = gzipSync(Buffer.alloc(20 * 1024 * 1024));
    assert.equal((await mine.fetch(`/api/saves/data?${new URLSearchParams({ key: KEY, at: String(now), hash: sha('') })}`, { method: 'PUT', body: new Uint8Array(bomb) })).status, 400);
    const { current } = await (await put(mine, '我的', now)).json() as any;
    assert.equal((await other.fetch(`/api/saves/data?id=${current.id}`)).status, 404);
    assert.deepEqual((await (await other.fetch('/api/saves')).json() as any).saves, []);
  });

  test('備份檔打得開，裡面有存檔', async () => {
    const db = openDatabase(kit.app.backup());
    assert.ok((db.prepare('SELECT COUNT(*) AS n FROM saves').get() as any).n > 0);
    db.close();
    // 同一天再備份一次也可以。
    kit.app.backup();
  });
});

describe('幫我過這關', () => {
  const PICTURE = 'data:image/webp;base64,AAAA';
  const add = (player: Player, info: object, data = '關卡') => {
    const about = Buffer.from(JSON.stringify(info)), length = Buffer.alloc(4);
    length.writeUInt32BE(about.length);
    return player.fetch('/api/moment', { method: 'POST', body: new Uint8Array(Buffer.concat([length, about, gzipSync(data)])) });
  };

  test('丟給朋友、朋友打開、再還回來；只有自己能收回', async () => {
    const stuck = await kit.join('卡關'), helper = await kit.join('高手'), game = { file: '雪人+兄弟.zip', core: 'nes', picture: PICTURE };
    const { id } = await (await add(stuck, game)).json() as any;
    const { moment } = await (await helper.fetch(`/api/moment?id=${id}`)).json() as any;
    assert.deepEqual([moment.name, moment.file, moment.parent], ['卡關', '雪人+兄弟.zip', null]);
    assert.equal(await (await helper.fetch(`/api/moment/data?id=${id}`)).text(), '關卡');
    const back = await (await add(helper, { ...game, parent: id }, '過關了')).json() as any;
    const { moments } = await (await stuck.fetch('/api/moments')).json() as any;
    assert.deepEqual([moments[0].id, moments[0].parent, moments[0].name], [back.id, id, '高手']);
    assert.equal((await helper.fetch(`/api/moment?id=${id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await stuck.fetch(`/api/moment?id=${id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await stuck.fetch(`/api/moment?id=${id}`)).status, 404);
  });

  test('不在架上的遊戲、不是圖片的圖片都不收', async () => {
    const player = await kit.join('亂丟');
    assert.equal((await add(player, { file: 'x.zip', core: 'nes', picture: PICTURE })).status, 400);
    assert.equal((await add(player, { file: '雪人+兄弟.zip', core: 'nes', picture: 'javascript:alert(1)' })).status, 400);
    for (const body of ['x', '沒有說明的內容', '\0\0\0\x02{}']) assert.equal((await player.fetch('/api/moment', { method: 'POST', body })).status, 400);
  });
});

test('存在資料庫裡的代碼和權杖都是雜湊', async () => {
  const player = await kit.join('雜湊'), token = player.cookie.split('=')[1]!, code = kit.app.accounts.invite();
  const everything = JSON.stringify([kit.app.db.prepare('SELECT * FROM sessions').all(), kit.app.db.prepare('SELECT * FROM codes').all()]);
  assert.ok(!everything.includes(token) && !everything.includes(code));
  assert.ok(everything.includes(sha(token)));
  assert.equal(gunzipSync(gzipSync('ok')).toString(), 'ok');
});
