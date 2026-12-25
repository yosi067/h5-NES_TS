import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { cornerPose, type Space, splits } from '../src/room3d/corner-view';

interface Anchors { board: { cork: { center: [number, number, number] } }; cabinet: { bays: Array<{ center: [number, number, number] }> } }
const { board, cabinet } = (JSON.parse(readFileSync('public/assets/room3d/models.json', 'utf8')) as { anchors: Anchors }).anchors;

/** 和 CameraRig 一樣的算法，把房間裡的一點換成畫面上的像素。 */
function look(space: Space, low: boolean): (at: [number, number, number]) => { x: number; y: number } {
  const { position, target, fov, shift } = cornerPose(space, low), camera = new THREE.PerspectiveCamera(fov, space.w / space.h, 0.05, 140);
  camera.position.copy(position);
  camera.lookAt(target);
  camera.setViewOffset(space.w, space.h, -(shift?.x ?? 0), -(shift?.y ?? 0), space.w, space.h);
  camera.updateMatrixWorld();
  return (at) => { const p = new THREE.Vector3(...at).project(camera); return { x: (p.x + 1) / 2 * space.w, y: (1 - p.y) / 2 * space.h }; };
}

const [x, y, z] = board.cork.center;
/** 二十四張照片貼滿時，四個角落那幾張的外框。 */
const photos: Array<[number, number, number]> = [-1, 1].flatMap((up) => [-1, 1].map((side): [number, number, number] => [x, y + up * (0.387 + 0.098), z + side * (0.6 + 0.102)]));
const toys = cabinet.bays.map(({ center }) => center);

/** 直立手機：上方按鈕到 58 像素、下方地點列佔 62 像素；加到主畫面的 iPhone 還要讓出瀏海和下緣。 */
const phones: Array<[string, Space]> = ([[393, 852], [393, 660], [390, 664], [375, 635], [375, 553], [360, 640], [412, 732], [412, 915], [320, 568], [820, 1180], [768, 1024]] as const)
  .map(([w, h]): [string, Space] => [`${w}×${h}`, { w, h, top: 58, bottom: 62 }]).concat([['393×852（加到主畫面）', { w: 393, h: 852, top: 117, bottom: 96 }]]);

describe('收藏角的視角', () => {
  it.each(phones)('%s：照片和玩具都露在上方按鈕和下方面板之間', (_, space) => {
    const split = splits(space), floor = space.h - space.bottom - 16 - (split || space.w < 372 ? 124 : 72);
    for (const [low, things] of split ? [[false, photos], [true, toys]] as const : [[false, [...photos, ...toys]]] as const) {
      const at = look(space, low);
      for (const thing of things) {
        const p = at(thing);
        expect(p.y).toBeGreaterThan(space.top + 2);
        expect(p.y).toBeLessThan(floor - 2);
        expect(p.x).toBeGreaterThan(4);
        expect(p.x).toBeLessThan(space.w - 4);
      }
    }
  });

  it('直立手機上每張照片都夠大，手指點得準；太矮才拆成兩半', () => {
    for (const [, space] of phones) {
      const at = look(space, false), wide = at([x, y, z + 0.24]).x - at([x, y, z]).x;
      expect(Math.abs(wide)).toBeGreaterThan(38);
    }
    expect(splits({ w: 393, h: 660, top: 58, bottom: 62 })).toBe(false);
    expect(splits({ w: 375, h: 553, top: 58, bottom: 62 })).toBe(true);
    // 橫拿的手機一直都是一次看一半，電腦看全部。
    expect(splits({ w: 852, h: 393, top: 58, bottom: 0 })).toBe(true);
    expect(splits({ w: 1440, h: 810, top: 58, bottom: 62 })).toBe(false);
  });

  it('量不到按鈕的那一瞬間也不會算出奇怪的視角', () => {
    for (const space of [{ w: 393, h: 852, top: 0, bottom: 0 }, { w: 320, h: 200, top: 58, bottom: 62 }, { w: 200, h: 220, top: 58, bottom: 62 }]) {
      for (const low of [false, true]) {
        const { fov, position } = cornerPose(space, low);
        expect(fov).toBeGreaterThan(5);
        expect(fov).toBeLessThan(120);
        expect(position.x).toBeGreaterThan(1);
        expect(position.x).toBeLessThan(5.6);
      }
    }
  });
});
