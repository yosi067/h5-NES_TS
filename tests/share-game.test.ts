import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayTitle, gameId, idFromAddress, sharePath } from '../src/catalog/game-link';
import { sharePage } from '../src/catalog/share-page';
import type { RomInfo } from '../src/app/types';

const roms = (JSON.parse(readFileSync('public/roms.json', 'utf8')) as { roms: RomInfo[] }).roms;

describe('每款遊戲的代號', () => {
  it('全部不一樣，而且一直是同一個', () => {
    expect(new Set(roms.map((rom) => gameId(rom.file))).size).toBe(roms.length);
    // 已經分享出去的連結靠它找遊戲，算法改了，舊連結就全部失效。
    expect(gameId('SuperMarioBros3.nes')).toBe('1grfg0k');
    expect(gameId('超级玛丽.nes')).toBe('1xov2y1');
  });

  it('從網址讀得回來，不認得的就當作沒有', () => {
    for (const rom of roms.slice(0, 20)) {
      const id = gameId(rom.file);
      expect(idFromAddress(`https://example.com/site/?g=${id}`)).toBe(id);
      expect(idFromAddress(`https://example.com/site/${sharePath(rom.file)}`)).toBe(id);
      expect(idFromAddress(`https://example.com/site/${sharePath(rom.file)}index.html`)).toBe(id);
    }
    for (const address of ['', '?lobby=3d', '?g=', '?g=<script>', '?g=../../x', 'g/', 'roms/a.zip']) expect(idFromAddress(`https://example.com/site/${address}`)).toBeNull();
  });

  it('名稱去掉主機標記，其他括號留著', () => {
    expect(displayTitle('超級瑪利歐兄弟 3 (NES)')).toBe('超級瑪利歐兄弟 3');
    expect(displayTitle('伊蘇國 3 (繁體中文 V0.99)')).toBe('伊蘇國 3 (繁體中文 V0.99)');
  });
});

describe('預覽頁', () => {
  const game = { id: 'abc123', title: '"越南" <大戰> & 3', about: '2000｜會變殭屍', image: 'https://example.com/site/g/abc123/cover.jpg' };

  it('通訊軟體讀得到封面和簡介，搜尋引擎不要收錄，人會轉到大廳', () => {
    const page = sharePage(game, 'https://example.com/site/');
    const doc = new DOMParser().parseFromString(page, 'text/html');
    const og = (name: string) => doc.querySelector(`meta[property="og:${name}"]`)?.getAttribute('content');
    expect([og('title'), og('description'), og('image'), og('url')]).toEqual([`來玩「${game.title}」`, game.about, game.image, 'https://example.com/site/g/abc123/']);
    expect(doc.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    expect(doc.querySelector('a')?.getAttribute('href')).toBe('../../?g=abc123');
    expect(page).toContain("location.replace('../../?g=abc123')");
  });

  it('不知道網站網址時不放圖片，連結還是能用', () => {
    const page = sharePage({ ...game, image: null }, '');
    expect(page).not.toContain('og:image');
    expect(page).not.toContain('og:url');
    expect(page).toContain('../../?g=abc123');
  });
});

vi.mock('../src/lobby/lobby-view', () => ({ romCatalog: [] }));
vi.mock('../src/room3d/covers', () => ({ loadCoverList: () => Promise.resolve(), largeCover: () => null }));

describe('打開朋友的連結', () => {
  const catalog: RomInfo[] = [{ name: '小蜜蜂 (NES)', file: '小蜜蜂.zip', system: 'nes', description: '左右移動，把整批敵人清光。' }];
  const start = vi.fn();
  let invite: typeof import('../src/session/invite');

  beforeEach(async () => {
    document.body.innerHTML = '';
    start.mockClear();
    invite = await import('../src/session/invite');
  });
  afterEach(() => { invite.closeInvite(); history.replaceState(null, '', '/'); });

  const visit = (search: string) => { history.replaceState(null, '', `/${search}`); invite.offerInvite(catalog, start); };

  it('先介紹遊戲，按了才開始；網址改回大廳，重新整理不會再問', () => {
    visit(`?perf=1&g=${gameId('小蜜蜂.zip')}`);
    expect(invite.isInviteOpen()).toBe(true);
    expect(document.getElementById('invite-title')?.textContent).toBe('小蜜蜂');
    expect(document.querySelector('.invite-about')?.textContent).toContain('左右移動');
    expect(location.search).toBe('?perf=1');
    expect(start).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>('.invite-start')!.click();
    expect(start).toHaveBeenCalledWith('小蜜蜂.zip');
    expect(invite.isInviteOpen()).toBe(false);
  });

  it('先逛逛：關掉，不載入', () => {
    visit(`?g=${gameId('小蜜蜂.zip')}`);
    document.querySelector<HTMLButtonElement>('.invite-later')!.click();
    expect(document.querySelector('.invite')).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it('遊戲已經拿掉：說一聲，大廳照常', () => {
    visit('?g=zzz999');
    expect(invite.isInviteOpen()).toBe(false);
    expect(document.querySelector('.toast-message')?.textContent).toContain('不在架上');
    expect(location.search).toBe('');
  });

  it('一般打開大廳：什麼都不會出現', () => {
    visit('');
    expect(document.body.childElementCount).toBe(0);
  });
});
