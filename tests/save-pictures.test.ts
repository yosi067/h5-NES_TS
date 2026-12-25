import { describe, expect, it, vi } from 'vitest';
import { pictureSize } from '../src/features/game-picture';
import { getSaveTime, onSaveRecorded, recordSaveTime } from '../src/features/save-meta';
import { matchPicture } from '../src/features/save-pictures';

const KEY = 'emu_savestate_nes_game_0';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => { map.delete(key); },
    setItem: (key, value) => { map.set(key, value); },
  };
}

describe('存檔格的小圖', () => {
  const entry = { key: KEY, at: 1000, url: 'data:image/webp;base64,AAAA' };

  it('時間對得上才是這次存檔的畫面', () => {
    expect(matchPicture(entry, 1000)).toBe(entry.url);
    expect(matchPicture(entry, 2000)).toBeNull();
  });

  it('沒拍到、存檔沒有時間紀錄，都當作沒有圖', () => {
    expect(matchPicture(undefined, 1000)).toBeNull();
    expect(matchPicture(entry, null)).toBeNull();
  });

  it('內容不是圖片就不用', () => {
    expect(matchPicture({ ...entry, url: 'javascript:alert(1)' }, 1000)).toBeNull();
  });

  it('尺寸照遊戲本身的比例；太小的放大到 160，太大的縮到 320', () => {
    expect(pictureSize(256, 4 / 3)).toEqual({ width: 256, height: 192 });
    expect(pictureSize(1280, 4 / 3)).toEqual({ width: 320, height: 240 });
    expect(pictureSize(144, 160 / 144)).toEqual({ width: 160, height: 144 });
  });

  it('直式的街機遊戲以高度為準', () => {
    expect(pictureSize(288, 3 / 4)).toEqual({ width: 216, height: 288 });
  });
});

describe('存檔成功的通知', () => {
  it('帶著同一個時間，之後才對得起來', () => {
    const storage = memoryStorage(), heard: Array<[string, number]> = [];
    onSaveRecorded((key, at) => { heard.push([key, at]); });
    recordSaveTime(storage, KEY, 1234);
    expect(heard).toEqual([[KEY, 1234]]);
    expect(getSaveTime(storage, KEY)).toBe(1234);
  });

  it('附加資訊出錯，存檔時間照樣記得住', () => {
    const storage = memoryStorage(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onSaveRecorded(() => { throw new Error('拍照失敗'); });
    expect(() => recordSaveTime(storage, KEY, 5678)).not.toThrow();
    expect(getSaveTime(storage, KEY)).toBe(5678);
    warn.mockRestore();
  });
});
