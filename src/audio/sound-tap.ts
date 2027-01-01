/**
 * 遊戲聲音的旁聽：錄音帶用。沒有人在聽的時候，三種來源的聲音都照原本的路走，什麼都不多做。
 */

/** samples 多聲道時左右交錯，-1 到 1；聽的人不可以留著這塊記憶體。 */
export type Listener = (samples: Float32Array, channels: number, rate: number) => void;

/** 網站自己的音效輸出（自製核心、FBNeo）正在被誰聽。 */
export let pageListener: Listener | null = null;

export function listenToPage(hear: Listener): () => void {
  pageListener = hear;
  return () => { if (pageListener === hear) pageListener = null; };
}


/** N64：核心把每一小段原始取樣送給播放的那一端，在門口抄一份。 */
export function listenToPort(port: MessagePort, hear: Listener): () => void {
  const send = port.postMessage.bind(port) as (message: unknown, transfer?: Transferable[]) => void;
  port.postMessage = (message: unknown, transfer?: unknown) => {
    const { type, samples, rate, gain, swapped } = (message ?? {}) as { type?: string; samples?: Int16Array; rate?: number; gain?: number; swapped?: boolean };
    if (type === 'samples' && samples && samples.length >= 2 && rate) {
      const copy = new Float32Array(samples.length & ~1), scale = (gain ?? 1) / 32768;
      for (let i = 0; i < copy.length; i++) copy[i] = samples[swapped ? i ^ 1 : i] * scale;
      try { hear(copy, 2, rate); } catch (error) { console.warn('[錄音帶] 收音失敗:', error); }
    }
    send(message, transfer as Transferable[] | undefined);
  };
  // 拿掉蓋上去的那一層，就露出原本的。
  return () => { delete (port as Partial<MessagePort>).postMessage; };
}


/** 聲音自己接好的核心（EmulatorJS）：從總音量那個節點另外牽一條線出來。 */
export async function listenToNode(node: AudioNode, hear: Listener, Worklet: typeof AudioWorkletNode): Promise<(() => void) | null> {
  const context = node.context as AudioContext;
  if (!context.audioWorklet) return null;
  await context.audioWorklet.addModule(new URL(`${import.meta.env.BASE_URL}sound-tap-worklet.js`, document.baseURI).href);
  const tap = new Worklet(context, 'sound-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit' });
  tap.port.onmessage = ({ data }: MessageEvent<Float32Array>) => hear(data, 2, context.sampleRate);
  node.connect(tap);
  // 它自己不出聲；接到喇叭，瀏覽器才會一直叫它做事。
  tap.connect(context.destination);
  return () => {
    tap.port.onmessage = null;
    tap.port.close();
    try { node.disconnect(tap); tap.disconnect(); } catch { /* 遊戲先關掉了 */ }
  };
}
