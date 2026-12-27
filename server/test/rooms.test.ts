import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { type Kit, type Line, start } from './kit.ts';

const GAME = { file: '雪人+兄弟.zip', title: '雪人兄弟', system: 'nes', alone: false };
let kit: Kit, count = 0;
before(async () => { kit = await start(300); });
after(() => kit.stop());

/** 每次都用新的人，測試之間不會互相影響。 */
const someone = async (): Promise<{ name: string; line: Line; id: number }> => {
  const name = `玩家${++count}`, player = await kit.join(name), line = await player.connect();
  return { name, line, id: (await line.next('hi')).me.id };
};
async function room() {
  const host = await someone(), guest = await someone();
  host.line.send({ t: 'open', game: GAME, build: 'b1' });
  const opened = await host.line.next('room');
  guest.line.send({ t: 'join', code: opened.code.toLowerCase(), build: 'b1' });
  const joined = await guest.line.next('room');
  await host.line.next((message) => message.t === 'members' && message.members.length === 2);
  return { host, guest, opened, joined };
}

describe('房間', () => {
  test('開房間、加入、互相知道誰在裡面', async () => {
    const { host, guest, opened, joined } = await room();
    assert.deepEqual([opened.slot, opened.role, joined.slot, joined.role], [0, 'host', 1, 'play']);
    assert.deepEqual(joined.members.map((member: any) => [member.name, member.role]), [[host.name, 'host'], [guest.name, 'play']]);
    assert.deepEqual(joined.game, GAME);
    // 手把用的權杖只給房主。
    assert.ok(opened.pad && !joined.pad);
  });

  test('從連結來的人，先看得到是誰的房間、在玩什麼', async () => {
    const { host, opened } = await room(), player = await kit.join('看看');
    const peek = async (code: string) => { const response = await player.fetch(`/api/room?code=${code}`); return response.ok ? (await response.json() as any).room : response.status; };
    assert.deepEqual(await peek(opened.code.toLowerCase()), { code: opened.code, name: host.name, game: GAME, open: false });
    assert.equal(await peek('0000'), 404);
  });

  test('按鍵只送給該收的人，並標明是誰送的', async () => {
    const { host, guest, opened } = await room(), watcher = await someone();
    watcher.line.send({ t: 'join', code: opened.code, build: 'b1', role: 'watch' });
    const { slot } = await watcher.line.next('room');
    const binary = (first: number) => (message: any) => Buffer.isBuffer(message) && message[0] === first;
    guest.line.send(Uint8Array.of(0, 7, 7));
    assert.deepEqual([...await host.line.next(binary(1))], [1, 7, 7]);
    host.line.send(Uint8Array.of(slot, 9));
    assert.deepEqual([...await watcher.line.next(binary(0))], [0, 9]);
    host.line.send(Uint8Array.of(1, 5));
    assert.deepEqual([...await guest.line.next(binary(0))], [0, 5]);
    assert.ok(![...watcher.line.inbox, ...guest.line.inbox].some((message) => Buffer.isBuffer(message)));
  });

  test('文字訊息可以給一個人，也可以給全部的人', async () => {
    const { host, guest } = await room();
    guest.line.send({ t: 'to', slot: 0, data: { ready: true } });
    assert.deepEqual(await host.line.next('from'), { t: 'from', slot: 1, data: { ready: true } });
    host.line.send({ t: 'say', data: { emoji: '👏' } });
    assert.deepEqual(await guest.line.next('from'), { t: 'from', slot: 0, data: { emoji: '👏' } });
  });

  test('只能有一個人加入一起玩；版本不同、代碼不對都進不去', async () => {
    const { opened } = await room(), late = await someone();
    const sorry = async (message: object) => { late.line.send({ t: 'join', build: 'b1', ...message }); return (await late.line.next('sorry')).why; };
    assert.equal(await sorry({ code: opened.code }), 'full');
    assert.equal(await sorry({ code: opened.code, build: 'old', role: 'watch' }), 'version');
    assert.equal(await sorry({ code: '0000' }), 'gone');
  });

  test('斷線的人回得來，位子還在；太久沒回來就離開', async () => {
    const { host, guest, joined } = await room();
    guest.line.socket.terminate();
    await host.line.next((message) => message.t === 'members' && message.members.some((member: any) => !member.here));
    const again = await someone();
    again.line.send({ t: 'back', code: joined.code, key: joined.key });
    assert.equal((await again.line.next('room')).slot, 1);
    again.line.socket.terminate();
    await host.line.next((message) => message.t === 'members' && message.members.length === 1);
    const late = await someone();
    late.line.send({ t: 'back', code: joined.code, key: joined.key });
    assert.equal((await late.line.next('sorry')).why, 'gone');
  });

  test('重新整理網頁的人，拿回自己剛剛的位子；別人還是要等', async () => {
    const host = await someone(), player = await kit.join('重整'), other = await kit.join('別人'), first = await player.connect();
    host.line.send({ t: 'open', game: GAME, build: 'b1' });
    const { code } = await host.line.next('room');
    first.send({ t: 'join', code, build: 'b1' });
    await first.next('room');
    first.socket.terminate();
    await host.line.next((message) => message.t === 'members' && message.members.some((member: any) => !member.here));
    const open = async (who: typeof player) => (await (await who.fetch(`/api/room?code=${code}`)).json() as any).room.open;
    assert.deepEqual([await open(player), await open(other)], [true, false]);
    const again = await player.connect();
    again.send({ t: 'join', code, build: 'b1' });
    assert.equal((await again.next('room')).role, 'play');
    const { members } = await host.line.next((message) => message.t === 'members' && message.members.length === 2 && message.members.every((member: any) => member.here));
    assert.deepEqual(members.map((member: any) => member.role), ['host', 'play']);
  });

  test('房主離開久一點，房間還在；伺服器重開之後可以要回同一個代碼', async () => {
    const { host, guest, opened } = await room();
    host.line.socket.terminate();
    await guest.line.next((message) => message.t === 'members' && !message.members[0].here);
    await new Promise((done) => setTimeout(done, 600));
    const again = await someone();
    again.line.send({ t: 'back', code: opened.code, key: opened.key });
    assert.equal((await again.line.next('room')).role, 'host');
    const other = await someone();
    other.line.send({ t: 'open', game: GAME, build: 'b1', wish: opened.code });
    assert.notEqual((await other.line.next('room')).code, opened.code);
    other.line.send({ t: 'leave' });
    await other.line.next('left');
    other.line.send({ t: 'open', game: GAME, build: 'b1', wish: 'WXYZ' });
    assert.equal((await other.line.next('room')).code, 'WXYZ');
  });

  test('房主離開，房間就關了', async () => {
    const { host, guest, opened } = await room();
    host.line.send({ t: 'leave' });
    await host.line.next('left');
    await guest.line.next('closed');
    guest.line.send({ t: 'join', code: opened.code, build: 'b1' });
    assert.equal((await guest.line.next('sorry')).why, 'gone');
  });

  test('房主換遊戲，大家都知道；不在架上的不算', async () => {
    const { host, guest } = await room();
    host.line.send({ t: 'playing', game: { ...GAME, title: '改名' } });
    assert.equal((await guest.line.next((message) => message.t === 'members' && message.game.title === '改名')).game.file, GAME.file);
    const other = await someone();
    other.line.send({ t: 'open', game: { ...GAME, file: 'nope.zip' }, build: 'b1' });
    await assert.rejects(other.line.next('room', 200));
  });

  test('房主玩不能連線的遊戲：房間停在上一款，但是朋友看得到他在玩什麼、知道不能連線', async () => {
    const { host, guest } = await room();
    host.line.send({ t: 'playing', game: { ...GAME, title: '一個人玩的', alone: true } });
    await guest.line.next((message) => message.t === 'friends' && message.friends.some((friend: any) => friend.name === host.name && friend.game.title === '一個人玩的' && friend.game.alone));
    host.line.send({ t: 'playing', game: { ...GAME, title: '下一款' } });
    assert.equal((await guest.line.next('members')).game.title, '下一款');
  });
});

describe('手機當手把', () => {
  test('有權杖就能進那個房間，不用登入；房間關了就斷線', async () => {
    const { host, opened } = await room(), pad = await kit.guest().connect(`?pad=${opened.pad}`);
    const { role, slot } = await pad.next('room');
    assert.equal(role, 'pad');
    pad.send(Uint8Array.of(0, 5, 1));
    assert.deepEqual([...await host.line.next((message) => Buffer.isBuffer(message))], [slot, 5, 1]);
    // 手把不能做別的事。
    pad.send({ t: 'open', game: GAME, build: 'b1' });
    pad.send({ t: 'knock', user: 1 });
    host.line.send({ t: 'leave' });
    await pad.next('closed');
    await assert.rejects(kit.guest().connect(`?pad=${opened.pad}`));
    await assert.rejects(kit.guest().connect('?pad=guess'));
  });
});

describe('誰在線上', () => {
  test('看得到朋友在玩什麼、有沒有開房間', async () => {
    const { host, opened } = await room(), me = await someone();
    const { friends } = await me.line.next((message) => message.t === 'friends' && message.friends.some((friend: any) => friend.name === host.name && friend.room));
    const entry = friends.find((friend: any) => friend.name === host.name);
    assert.deepEqual([entry.room, entry.open, entry.game.title], [opened.code, false, '雪人兄弟']);
    host.line.socket.terminate();
    await me.line.next((message) => message.t === 'friends' && !message.friends.some((friend: any) => friend.name === host.name));
  });

  test('敲門：對方答應了才拿得到房間代碼', async () => {
    const solo = await someone(), me = await someone();
    solo.line.send({ t: 'playing', game: GAME });
    me.line.send({ t: 'knock', user: solo.id, want: 'watch' });
    const { from, want } = await solo.line.next('knock');
    assert.deepEqual([from.name, want], [me.name, 'watch']);
    solo.line.send({ t: 'answer', user: me.id, yes: false });
    assert.equal((await me.line.next('answer')).code, null);
    solo.line.send({ t: 'open', game: GAME, build: 'b1' });
    const { code } = await solo.line.next('room');
    solo.line.send({ t: 'answer', user: me.id, yes: true });
    assert.equal((await me.line.next('answer')).code, code);
  });
});

test('沒登入、從別的網站來、亂送東西，都連不上', async () => {
  await assert.rejects(kit.guest().connect());
  const player = await kit.join('外站');
  await assert.rejects(new Promise((done, fail) => {
    const socket = new WebSocket(`${kit.base.replace('http', 'ws')}/api/ws`, { origin: 'https://evil.test', headers: { cookie: player.cookie } });
    socket.on('open', done); socket.on('error', fail);
  }));
  const line = await player.connect();
  line.socket.send('not json');
  await assert.rejects(line.next('never', 1000));
  assert.equal(line.closed, 1003);
});
