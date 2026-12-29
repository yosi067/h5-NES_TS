import { describe, expect, it } from 'vitest';
import { selectN64PerformanceProfile } from '../src/n64/performance';

function device(overrides: Partial<Navigator & { deviceMemory?: number }>) {
  return {
    userAgent: 'Desktop Browser',
    hardwareConcurrency: 8,
    maxTouchPoints: 0,
    ...overrides,
  } as Navigator & { deviceMemory?: number };
}

const ANDROID = 'Mozilla/5.0 (Linux; Android 14) Mobile';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)';

describe('依裝置決定 N64 畫面大小', () => {
  it('電腦', () => {
    expect(selectN64PerformanceProfile(device({}), 1440)).toMatchObject({ name: 'desktop', width: 640, height: 480 });
  });

  it.each([
    ['記憶體只有 4 GB', { hardwareConcurrency: 8, deviceMemory: 4 }],
    ['只有四個核心', { hardwareConcurrency: 4, deviceMemory: 8 }],
  ])('入門 Android：%s', (_, hardware) => {
    expect(selectN64PerformanceProfile(device({ userAgent: ANDROID, maxTouchPoints: 5, ...hardware }), 412))
      .toMatchObject({ name: 'mobile-low-end', width: 320, height: 240 });
  });

  it('其他 Android', () => {
    expect(selectN64PerformanceProfile(device({ userAgent: ANDROID, maxTouchPoints: 5, deviceMemory: 8 }), 412))
      .toMatchObject({ name: 'mobile', width: 640, height: 480 });
  });

  it('Safari 只肯說有兩個核心，不能因此把 iPhone 當成入門機', () => {
    expect(selectN64PerformanceProfile(device({ userAgent: IPHONE, hardwareConcurrency: 2, maxTouchPoints: 5 }), 430))
      .toMatchObject({ name: 'ios', width: 640, height: 480, mainLoopTimingMode: 0 });
  });
});
