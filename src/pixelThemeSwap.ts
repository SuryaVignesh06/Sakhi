/**
 * Dark ↔ light as a pixel swap.
 *
 * The React Bits <PixelSwap /> (components/reactbits/PixelSwap.tsx) swaps two
 * pieces of content by opening a grid of pixels over them in a pattern. The
 * whole app cannot be rendered twice to do that literally, so the theme uses
 * the same idea on one overlay: a grid of rounded pixels in the NEW theme's
 * background opens across the screen in a diagonal sweep (the same easing,
 * start scale and fade PixelSwap uses), the theme flips underneath while the
 * screen is covered, and the pixels close again continuing the sweep — the new
 * theme showing through. Light→dark sweeps from the top-left, dark→light from
 * the bottom-right, so each direction is the other played backwards.
 */

const MAX_PIXELS = 260;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const BG = { dark: '#000000', light: '#fafafa' } as const;

let running = false;

const noise = (seed: number) => {
  const v = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};

export function pixelThemeSwap(to: 'light' | 'dark', apply: () => void, opts: { duration?: number } = {}): void {
  if (running || typeof document === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }
  running = true;

  const total = opts.duration ?? 520; // the sweep, each half
  const pixelMs = 300;
  const W = window.innerWidth;
  const H = window.innerHeight;
  let size = 72;
  let cols = Math.ceil(W / size);
  let rows = Math.ceil(H / size);
  if (cols * rows > MAX_PIXELS) {
    size = Math.ceil(size * Math.sqrt((cols * rows) / MAX_PIXELS));
    cols = Math.ceil(W / size);
    rows = Math.ceil(H / size);
  }
  const ox = (W - cols * size) / 2;
  const oy = (H - rows * size) / 2;

  const overlay = document.createElement('div');
  overlay.setAttribute('aria-hidden', 'true');
  Object.assign(overlay.style, {
    position: 'fixed', inset: '0', zIndex: '2147483000', pointerEvents: 'none', overflow: 'hidden',
  } as CSSStyleDeclaration);

  const forward = to === 'dark';
  const cells: { el: HTMLDivElement; offset: number }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = cols <= 1 ? 0.5 : c / (cols - 1);
      const y = rows <= 1 ? 0.5 : r / (rows - 1);
      const diag = forward ? (x + y) / 2 : 1 - (x + y) / 2;
      const offset = diag * 0.85 + noise(r * cols + c + 1) * 0.15;
      const el = document.createElement('div');
      Object.assign(el.style, {
        position: 'absolute',
        left: `${ox + c * size}px`, top: `${oy + r * size}px`,
        width: `${size}px`, height: `${size}px`,
        borderRadius: '24%',
        background: BG[to],
        opacity: '0',
        willChange: 'transform, opacity',
      } as CSSStyleDeclaration);
      overlay.appendChild(el);
      cells.push({ el, offset });
    }
  }
  document.body.appendChild(overlay);

  /* Rounded pixels grow past their box so the corners close with no gaps. */
  const full = 1.32;
  const cover = cells.map(({ el, offset }) =>
    el.animate(
      [
        { opacity: 0, transform: `scale(0.35) rotate(-8deg)` },
        { opacity: 1, transform: `scale(${full}) rotate(0deg)` },
      ],
      { duration: pixelMs, delay: offset * total, easing: EASE, fill: 'forwards' },
    ),
  );

  const finish = () => { overlay.remove(); running = false; };

  Promise.all(cover.map((a) => a.finished.catch(() => null))).then(() => {
    apply();
    /* Let the new theme paint under the cover before opening it. */
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const open = cells.map(({ el, offset }) =>
        el.animate(
          [
            { opacity: 1, transform: `scale(${full}) rotate(0deg)` },
            { opacity: 0, transform: `scale(0.35) rotate(8deg)` },
          ],
          { duration: pixelMs, delay: offset * total, easing: EASE, fill: 'forwards' },
        ),
      );
      Promise.all(open.map((a) => a.finished.catch(() => null))).then(finish, finish);
    }));
  }, () => { apply(); finish(); });
}
