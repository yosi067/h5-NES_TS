/** 把經過的聲音原樣抄一份送回主畫面（錄音帶用，見 src/audio/sound-tap.ts）。自己不出聲。 */
const FRAMES = 2048;

class SoundTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(FRAMES * 2);
    this.used = 0;
  }

  process([input]) {
    const [left, right = left] = input;
    for (let i = 0; left && i < left.length; i++) {
      this.samples[this.used++] = left[i];
      this.samples[this.used++] = right[i];
      if (this.used < this.samples.length) continue;
      this.port.postMessage(this.samples, [this.samples.buffer]);
      this.samples = new Float32Array(FRAMES * 2);
      this.used = 0;
    }
    return true;
  }
}

registerProcessor('sound-tap', SoundTap);
