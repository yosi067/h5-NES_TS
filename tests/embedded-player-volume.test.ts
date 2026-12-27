import { afterEach, expect, it, vi } from 'vitest';
import { startSnes9xBackend } from '../src/snes/snes9x-backend';

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it('備用核心每次都開到最大聲，就算瀏覽器記著以前的一半', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:game', revokeObjectURL: () => undefined }));
  const host = document.body.appendChild(document.createElement('div'));
  const starting = startSnes9xBackend(host, new ArrayBuffer(8), 'game.sfc');

  const setVolume = vi.fn();
  const player = { started: true, gameManager: { getSaveFilePath: () => 'game.srm' }, volume: 0.5, setVolume };
  Object.assign(host.querySelector('iframe')!.contentWindow!, { EJS_emulator: player });
  await starting;

  expect(player.volume).toBe(1);
  expect(setVolume).toHaveBeenLastCalledWith(1);
});
