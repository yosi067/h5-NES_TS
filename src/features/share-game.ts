/**
 * 把正在玩的遊戲分享給朋友：手機打開內建的分享選單，電腦直接複製連結。
 */
import { gameId, sharePath } from '../catalog/game-link';
import { showAppAlert, showToast } from '../ui/dialogs';

/** 打包好的網站，每款遊戲有自己的預覽頁；開發伺服器沒有，直接用大廳的網址。 */
export function gameLink(file: string): string {
  return new URL(import.meta.env.PROD ? sharePath(file) : `?g=${gameId(file)}`, new URL(import.meta.env.BASE_URL, location.href)).href;
}

export function shareGame(file: string, title: string): Promise<void> {
  return shareLink(gameLink(file), title, `來玩「${title}」`);
}

/** 手機打開內建的分享選單，電腦直接複製連結。 */
export async function shareLink(url: string, title: string, text: string): Promise<void> {
  if (typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (error) {
      // 使用者自己關掉分享選單就算了；真的打不開才改成複製連結。
      if (error instanceof Error && error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('🔗 連結已複製，貼給朋友就好');
  } catch {
    void showAppAlert(url, '複製這個連結給朋友');
  }
}
