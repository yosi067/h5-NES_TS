/**
 * 大張封面：拿在手上的卡帶與資訊卡用的高解析版本（public/assets/covers-large，由 tools/room3d/fetch-large-covers.mjs 收集）。
 * 架上兩百多片仍然用原本的小圖；沒有大圖的遊戲也沿用小圖。
 */
import { getPublicAssetUrl } from '../app/assets';
import type { RomInfo } from '../app/types';

interface LargeCover { file: string; w: number; h: number }

let list: Record<string, LargeCover> = {};
let job: Promise<void> | null = null;

/** 下載大封面的清單（幾 KB）；圖片等真的要看時才一張一張下載。 */
export function loadCoverList(): Promise<void> {
  return job ??= fetch(getPublicAssetUrl('assets/covers-large/list.json'))
    .then((response) => (response.ok ? response.json() as Promise<{ covers: Record<string, LargeCover> }> : null))
    .then((data) => { if (data) list = data.covers; }, () => { job = null; });
}

/** @returns 大封面的網址與長寬比；沒有就回傳 null。 */
export function largeCover(rom: RomInfo): { url: string; aspect: number } | null {
  const cover = rom.cover ? list[rom.cover] : undefined;
  return cover ? { url: getPublicAssetUrl(`assets/covers-large/${cover.file}`), aspect: cover.w / cover.h } : null;
}
