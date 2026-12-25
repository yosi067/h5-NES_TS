/**
 * N64 核心每畫一個畫面之前都要先過這一關：遊戲暫停時不放行，離開遊戲前先讓它停好。
 */
export interface FrameGate {
  setFrozen(frozen: boolean): void;
  /** 核心每一圈開始前會先問；回傳 false 就跳過這一圈。 */
  mayRun(): boolean;
  /**
   * 停在兩個畫面之間，停好了才回來；停了就不再放行。
   * 核心常常停在一個畫面的中間等東西（剛開機時尤其久），這時關掉它，
   * 醒來後會在空的卡帶上一直跑，整個分頁就卡死了。
   */
  park(limitMs?: number): Promise<void>;
}

export function createFrameGate(): FrameGate {
  let frozen = false;
  let parking: Promise<void> | null = null;
  let onParked = (): void => undefined;
  return {
    setFrozen(value) {
      frozen = value;
    },
    mayRun() {
      if (parking) onParked();
      return !frozen && !parking;
    },
    park(limitMs = 4000) {
      parking ??= new Promise((resolve) => {
        onParked = resolve;
        // 核心已經不會動了就不等它。
        setTimeout(resolve, limitMs);
      });
      return parking;
    },
  };
}
