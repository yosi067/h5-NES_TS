export interface N64PerformanceProfile {
  name: 'desktop' | 'ios' | 'mobile' | 'mobile-low-end';
  width: number;
  height: number;
  /** 只有備用的舊核心（npm 1.5.7）會看：0 是跟著螢幕更新，1 是最短的計時器。 */
  mainLoopTimingMode: number;
}

interface NavigatorHardwareInfo extends Navigator {
  deviceMemory?: number;
}

export function selectN64PerformanceProfile(
  nav: NavigatorHardwareInfo = navigator,
  viewportWidth = window.innerWidth,
): N64PerformanceProfile {
  const mobileUserAgent = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent);
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const touchTablet = nav.maxTouchPoints > 1 && viewportWidth <= 1366;
  const mobile = mobileUserAgent || touchTablet || (coarsePointer && viewportWidth <= 1180);
  const memory = nav.deviceMemory;
  const cores = nav.hardwareConcurrency ?? 4;
  const ios = /iPhone|iPad|iPod/i.test(nav.userAgent);
  // Safari 可能基於隱私只報出少量核心，不能用 hardwareConcurrency 判定 iOS 裝置等級。
  const lowEnd = mobile && !ios && ((memory !== undefined && memory <= 4) || cores <= 4);

  // 320x240 是原機的大小，放大到手機上看得出鋸齒；弱的手機才用。
  if (lowEnd) return { name: 'mobile-low-end', width: 320, height: 240, mainLoopTimingMode: 1 };
  if (ios) return { name: 'ios', width: 640, height: 480, mainLoopTimingMode: 0 };
  if (mobile) return { name: 'mobile', width: 640, height: 480, mainLoopTimingMode: 1 };
  return { name: 'desktop', width: 640, height: 480, mainLoopTimingMode: 0 };
}
