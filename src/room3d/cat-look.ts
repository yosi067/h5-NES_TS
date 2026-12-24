/** 貓的毛色：柔和的橘虎斑，胸口、腳掌與嘴邊是奶油色。參考實拍照片，不用鮮橘色。 */
import type { FaceColors } from './cat-face';
import type { Coat } from './fur';

export const COAT: Coat = { base: '#dcb185', dark: '#b57a49', cream: '#f0e4d3', pink: '#e2b094', under: '#efe2cf', tick: '#8f5a34' };
export const FACE: FaceColors = { base: '#daac7e', dark: '#b2743f', cream: '#f1e6d6', line: '#4a2c20', nose: '#dda092' };
/** 虎斑的密度：2 公尺長的背脊上有幾圈。 */
export const STRIPES = 58;
