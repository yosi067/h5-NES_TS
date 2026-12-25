/**
 * 把回憶牆的照片帶出收藏室：存成圖檔，或打開手機、電腦內建的分享選單。
 * 圖檔是在自己的裝置上畫好的，不會傳到任何地方。
 */
import { downloadBlob, timestampForFile } from '../app/storage';

/** 檔名：遊戲名稱加上拍照的時間；檔名不能用的字換成空白。 */
export function pictureName(title: string, at: number): string {
  const clean = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return `${clean || '遊戲照片'}-${timestampForFile(new Date(at))}.jpg`;
}

/** 這台裝置能不能直接把圖片交給別的 App；電腦和手機的瀏覽器不一定都有。 */
export function canSharePictures(): boolean {
  try {
    return typeof navigator.share === 'function' && Boolean(navigator.canShare?.({ files: [new File(['0'], 'photo.jpg', { type: 'image/jpeg' })] }));
  } catch { return false; }
}

export function savePicture(file: File): void { downloadBlob(file, file.name); }

/** @returns 使用者自己關掉分享選單也算完成；只有真的打不開才是 false */
export async function sharePicture(file: File): Promise<boolean> {
  // 只給圖片，不附文字：有些 App 收到文字就會把圖片丟掉。
  try { await navigator.share({ files: [file] }); return true; } catch (error) { return error instanceof Error && error.name === 'AbortError'; }
}
