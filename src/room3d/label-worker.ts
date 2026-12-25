/** 印標籤的背景執行緒：下載封面、去補邊、排字都在這裡做，房間才不會頓。對話的另一頭是 label-press.ts。 */
import { press, type Print, type PrintJob } from './labels';

export type PressRequest = PrintJob & { id: number };
/** print 是 null 代表這裡印不出來。 */
export interface PressReply { id: number; print: Print | null }

const scope = self as unknown as { postMessage(reply: PressReply, transfer: Transferable[]): void; onmessage: (event: MessageEvent<PressRequest>) => void };

scope.onmessage = ({ data }) => {
  const { id } = data;
  press(data).then((print) => scope.postMessage({ id, print }, [print.pixels]), () => scope.postMessage({ id, print: null }, []));
};
