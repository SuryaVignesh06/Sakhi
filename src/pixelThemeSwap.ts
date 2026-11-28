/** Immediate, interruptible theme fade; preserves the existing theme entry point. */
let cleanup: ReturnType<typeof setTimeout> | undefined;

export function pixelThemeSwap(_to: 'light' | 'dark' | 'glass', apply: () => void, opts: { duration?: number } = {}): void {
  clearTimeout(cleanup);
  const root = document.documentElement;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    root.classList.remove('theme-changing');
    apply();
    return;
  }
  const duration = opts.duration ?? 320;
  root.style.setProperty('--theme-duration', `${duration}ms`);
  root.classList.add('theme-changing');
  // Install transitions before repainting; rapid toggles retarget the current fade.
  void root.offsetWidth;
  apply();
  cleanup = setTimeout(() => root.classList.remove('theme-changing'), duration + 50);
}
