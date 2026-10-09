import {
  moveMouse, clickMouse, wheelMouse, pressCombo, typeText, vkFor, asInputFrom, nudgeMouse, clickHere, mouseButton,
} from './agent.js';

/**
 * Input from the phone's mirror, shared by the HTTP route and the mirror's
 * socket.
 *
 * Applied strictly in the order it was sent, through one chain: two quick
 * requests (a tap, then the first letters typed) must never overtake each
 * other, whichever way they arrived.
 *
 * Coordinates are normalised (0..1) and forwarded straight to the agent, which
 * positions the cursor with an ABSOLUTE mouse event — correct on any
 * resolution or display scaling, with no screen-size lookup in the hot path.
 * `remote` is itself "screen mirroring PLUS mouse/keyboard control" (see
 * permissions.ts), so a device granted it may drive input inside the mirror.
 */

export interface ScreenInputEvent {
  type?: string;
  x?: number; y?: number;
  dx?: number; dy?: number;
  button?: string; count?: number; down?: boolean;
  text?: string;
  key?: string; keys?: string[]; mods?: string[];
}

let chain: Promise<unknown> = Promise.resolve();
function inOrder<T>(fn: () => Promise<T>): Promise<T> {
  const job = chain.then(fn, fn);
  chain = job.catch(() => {});
  return job;
}

/** Applies a batch; true when it ended with a left click (a text box may now have the caret). */
export function applyScreenInput(events: ScreenInputEvent[]): Promise<boolean> {
  return inOrder(() => asInputFrom('phone', async () => {
    let clicked = false;
    for (const ev of events) {
      switch (ev.type) {
        case 'move':
          await moveMouse(Number(ev.x), Number(ev.y));
          break;
        case 'click':
          /* No position: the trackpad's tap, where the pointer already is. */
          if (ev.x === undefined || ev.y === undefined) {
            await clickHere(ev.button === 'right' ? 'right' : 'left', ev.count === 2 ? 2 : 1);
          } else {
            await clickMouse(Number(ev.x), Number(ev.y), ev.button === 'right' ? 'right' : 'left', ev.count === 2 ? 2 : 1);
          }
          clicked = ev.button !== 'right';
          break;
        case 'nudge':
          await nudgeMouse(Number(ev.dx) || 0, Number(ev.dy) || 0);
          break;
        case 'button':
          await mouseButton(ev.button === 'right' ? 'right' : 'left', ev.down === true);
          if (ev.down === false && ev.button !== 'right') clicked = true;
          break;
        case 'wheel':
          await wheelMouse(Math.round(Number(ev.dx) || 0), Math.round(Number(ev.dy) || 0));
          break;
        case 'text':
          await typeText(String(ev.text ?? ''));
          break;
        case 'key': {
          const vks = (Array.isArray(ev.keys) ? ev.keys : [ev.key]).map((k) => vkFor(String(k))).filter((v): v is number => v !== null);
          const mods = (Array.isArray(ev.mods) ? ev.mods : []).map((k) => vkFor(String(k))).filter((v): v is number => v !== null);
          if (vks.length) await pressCombo(vks, mods);
          break;
        }
      }
    }
    return clicked;
  }));
}
