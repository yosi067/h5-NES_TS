import { afterEach, describe, expect, it, vi } from 'vitest';
import { canSharePictures, pictureName, sharePicture } from '../src/room3d/photo-share';

const picture = () => new File(['x'], 'a.jpg', { type: 'image/jpeg' });
const fail = (name: string) => () => Promise.reject(Object.assign(new Error(name), { name }));

describe('把照片帶出收藏室', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('檔名看得出是哪一款、什麼時候拍的，而且每個系統都存得下來', () => {
    const at = new Date(2026, 11, 25, 9, 5, 7).getTime();
    expect(pictureName('超級瑪利歐世界', at)).toBe('超級瑪利歐世界-20261225-090507.jpg');
    expect(pictureName('侍魂: "天草" / 降臨?', at)).toBe('侍魂 天草 降臨-20261225-090507.jpg');
    expect(pictureName(' \n:: ', at)).toBe('遊戲照片-20261225-090507.jpg');
  });

  it('瀏覽器收得下圖片才顯示分享', () => {
    vi.stubGlobal('navigator', {});
    expect(canSharePictures()).toBe(false);
    vi.stubGlobal('navigator', { share: () => undefined });
    expect(canSharePictures()).toBe(false);
    vi.stubGlobal('navigator', { share: () => undefined, canShare: ({ files }: { files: File[] }) => files[0].type === 'image/jpeg' });
    expect(canSharePictures()).toBe(true);
    vi.stubGlobal('navigator', { share: () => undefined, canShare: () => { throw new TypeError('舊版瀏覽器'); } });
    expect(canSharePictures()).toBe(false);
  });

  it('自己關掉分享選單不算失敗；真的打不開才改用下載', async () => {
    const share = vi.fn((_: { files: File[]; text?: string }) => Promise.resolve());
    vi.stubGlobal('navigator', { share });
    expect(await sharePicture(picture())).toBe(true);
    expect(Object.keys(share.mock.calls[0][0])).toEqual(['files']);
    vi.stubGlobal('navigator', { share: fail('AbortError') });
    expect(await sharePicture(picture())).toBe(true);
    vi.stubGlobal('navigator', { share: fail('NotAllowedError') });
    expect(await sharePicture(picture())).toBe(false);
  });
});
