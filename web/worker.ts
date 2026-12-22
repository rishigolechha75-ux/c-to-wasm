/** Runs a compiled program away from the page, so the page stays usable and can stop it. */
import { runWasm } from '../src/host.ts';

onmessage = async (e: MessageEvent<Uint8Array>) => {
  const decoder = new TextDecoder();
  try {
    const r = await runWasm(e.data, {
      write: b => postMessage({ k: 'text', text: decoder.decode(b, { stream: true }) }),
      draw: (pixels, w, h) => postMessage({ k: 'draw', pixels, w, h }),
    });
    postMessage({ k: 'done', ...r });
  } catch (err) { postMessage({ k: 'done', code: 1, trap: (err as Error).message, ms: 0 }); }
};
