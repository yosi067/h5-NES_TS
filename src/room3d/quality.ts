/**
 * 畫質分級：精緻度隨裝置調整，並依實際幀率自動增減解析度。
 */
export type QualityTier = 'high' | 'medium' | 'low';

export interface QualityProfile {
  tier: QualityTier;
  /** 一幀最多畫幾個像素（所有解析度都不超過這個量）。 */
  maxPixels: number;
  maxPixelRatio: number;
  samples: number;
  bloom: boolean;
  reflection: number;
  shadowSize: number;
  shadowLights: number;
  textureSize: number;
  labelWidth: number;
  /** 沒有人操作時的更新率；操作與轉場時一律全速。 */
  idleFps: number;
}

export const QUALITY: Record<QualityTier, QualityProfile> = {
  high: { tier: 'high', maxPixels: 5_200_000, maxPixelRatio: 2, samples: 4, bloom: true, reflection: 0.5, shadowSize: 2048, shadowLights: 3, textureSize: 1024, labelWidth: 320, idleFps: 60 },
  medium: { tier: 'medium', maxPixels: 2_000_000, maxPixelRatio: 1.75, samples: 4, bloom: true, reflection: 0, shadowSize: 1024, shadowLights: 2, textureSize: 1024, labelWidth: 256, idleFps: 30 },
  low: { tier: 'low', maxPixels: 900_000, maxPixelRatio: 1.5, samples: 0, bloom: true, reflection: 0, shadowSize: 1024, shadowLights: 1, textureSize: 512, labelWidth: 192, idleFps: 24 },
};

export interface DeviceHints {
  touch: boolean;
  deviceMemory?: number;
  cores?: number;
  renderer: string;
}

export function chooseQuality(hints: DeviceHints): QualityTier {
  if (/swiftshader|llvmpipe|software|microsoft basic/i.test(hints.renderer)) return 'low';
  if (hints.touch) {
    const weak = (hints.deviceMemory !== undefined && hints.deviceMemory <= 4)
      || (hints.cores !== undefined && hints.cores <= 4)
      || /adreno \(tm\) [2-5]\d\d|mali-(4|t|g3|g5[0-2])|powervr/i.test(hints.renderer);
    return weak ? 'low' : 'medium';
  }
  if (/nvidia|geforce|rtx|radeon (rx|pro)|apple m\d/i.test(hints.renderer)) return 'high';
  return 'medium';
}

/** 低一級的畫質；已經最低就不變。 */
export const gentler = (tier: QualityTier): QualityTier => (tier === 'high' ? 'medium' : 'low');

/**
 * 動態解析度：連續掉幀就降，長時間寬裕才升，避免來回跳動。
 * 回傳新的比例；不需要變更時回傳 null。
 */
export class ResolutionGovernor {
  scale = 1;
  private slow = 0;
  private fast = 0;

  constructor(private readonly min = 0.55) {}

  /** @param frameMs 這一幀與上一幀的間隔。 */
  sample(frameMs: number): number | null {
    if (frameMs > 250) return null; // 分頁切換或載入造成的停頓不算
    if (frameMs > 21) { this.slow++; this.fast = 0; } else if (frameMs < 17.5) { this.fast++; this.slow = Math.max(0, this.slow - 0.5); }
    if (this.slow >= 24 && this.scale > this.min) {
      this.slow = 0;
      this.scale = Math.max(this.min, this.scale * 0.85);
      return this.scale;
    }
    if (this.fast >= 900 && this.scale < 1) {
      this.fast = 0;
      this.scale = Math.min(1, this.scale * 1.08);
      return this.scale;
    }
    return null;
  }
}
