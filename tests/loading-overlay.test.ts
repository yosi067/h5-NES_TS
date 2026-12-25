import { beforeEach, describe, expect, it } from 'vitest';
import { canCancelLoad, downloadStatus, isGameLoading, showGameLoading, showLoadCancel } from '../src/ui/loading-overlay';

const MB = 1024 * 1024;

describe('下載進度的文字', () => {
  it('大遊戲寫出已經下載多少', () => {
    expect(downloadStatus(28 * MB, 79 * MB)).toBe('已下載 28 / 79 MB（35%）');
  });

  it('10 MB 以下多一位小數，數字才看得出在動', () => {
    expect(downloadStatus(0.6 * MB, 2.4 * MB)).toBe('已下載 0.6 / 2.4 MB（25%）');
  });

  it('很小的遊戲只寫百分比', () => {
    expect(downloadStatus(100, 400)).toBe('正在下載遊戲檔案… 25%');
  });

  it('伺服器先壓縮過、實際比說好的大時，不寫出錯的大小', () => {
    expect(downloadStatus(5 * MB, 4 * MB)).toBe('正在下載遊戲檔案… 100%');
  });
});

describe('取消下載的按鈕', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="game-loading-overlay" hidden><button id="game-loading-cancel" disabled></button></div>';
  });

  it('只有下載時可以按，其他時候留著位置但按不到', async () => {
    expect(isGameLoading()).toBe(false);
    await showGameLoading('越南大戰', '正在下載…');
    showLoadCancel(true);
    expect(isGameLoading()).toBe(true);
    expect(canCancelLoad()).toBe(true);
    showLoadCancel(false);
    expect(canCancelLoad()).toBe(false);
    expect(document.getElementById('game-loading-cancel')!.classList.contains('is-off')).toBe(true);
  });
});
