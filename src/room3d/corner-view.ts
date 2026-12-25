/**
 * 收藏角的視角：純計算，不碰畫面。軟木板在上、展示櫃在下，
 * 直立手機上兩個都要露在上方按鈕和下方面板之間，最新的照片（第一排）才點得到。
 */
import * as THREE from 'three';
import type { Pose } from './camera-rig';

/** 畫面大小，以及上方按鈕、下方地點列各佔掉多少（像素）。 */
export interface Space { w: number; h: number; top: number; bottom: number }

const WALL = 5.72, MIDDLE = 2.8, WIDE = 1.62;
/** 由低到高的範圍（公尺）；展示櫃比牆面突出，看起來會大一點，多留一些。 */
const SPAN = { all: [-0.08, 2.38], board: [1.17, 2.38], cabinet: [-0.07, 1.07] } as const;
/** 直立的畫面上，一公尺少於這麼多像素時照片就小得不好點了：改成一次看一半。 */
const TINY = 165;
const { degToRad, radToDeg } = THREE.MathUtils;

/** 地點列上面那塊面板連同間隔佔多高：說明和按鈕擠不進同一排時是兩排。 */
const panel = (w: number, split: boolean) => 36 + (split || w < 372 ? 124 : 72);

/** 某個範圍放進中間那塊空位時，一公尺是幾個像素。 */
const fit = ({ w, h, top, bottom }: Space, [low, high]: readonly [number, number], split: boolean) => Math.min((h - top - bottom - panel(w, split)) / (high - low), w / WIDE);

/** 高度不夠，一次只看一半：上面的軟木板，或下面的展示櫃。 */
export const splits = (space: Space): boolean => (space.w >= space.h ? space.h < 480 : fit(space, SPAN.all, false) < TINY);

/**
 * @param low 只看一半時，看的是下面的展示櫃
 * 房間前面沒有牆，所以寬螢幕上畫面右緣停在牆的盡頭，收藏角會偏右。
 */
export function cornerPose(space: Space, low: boolean): Pose {
  const { w, h, top, bottom } = space, split = splits(space), half = split ? low ? 'cabinet' : 'board' : null;
  if (w < h) {
    const span = SPAN[half ?? 'all'], y = (span[0] + span[1]) / 2, seen = Math.min(5.2, h / Math.max(1, fit(space, span, split)));
    const distance = Math.min(4.6, seen / 2 / Math.tan(degToRad(22)));
    return {
      position: new THREE.Vector3(WALL - distance, y + 0.13, MIDDLE), target: new THREE.Vector3(WALL, y, MIDDLE), fov: radToDeg(Math.atan(seen / 2 / distance)) * 2,
      shift: { x: 0, y: (top - bottom - panel(w, split)) / 2 },
    };
  }
  const distance = 3.9, end = 4.14, tall = half ? 1.62 : 2.62, z = MIDDLE + 0.15, y = half === 'board' ? 1.752 : half ? 0.42 : 1.24;
  const side = Math.atan(tall / 2 / distance * w / h), turn = Math.max(Math.atan2(z - MIDDLE, distance), side - Math.atan2(end - z, distance));
  return {
    position: new THREE.Vector3(WALL - distance, y + 0.12, z), target: new THREE.Vector3(WALL, y, z - Math.tan(turn) * distance), fov: radToDeg(Math.atan(tall / 2 / distance)) * 2,
    shift: { x: 0, y: half ? 0 : h * -0.03 },
  };
}
