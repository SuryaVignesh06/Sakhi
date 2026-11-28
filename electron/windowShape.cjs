// Match renderer clipping with a real native hit-test/drawing region. CSS alone
// cannot remove the Windows backing surface outside a rounded app shell.
function roundedWindowRects(width, height, radius = 26) {
  const r = Math.min(radius, Math.floor(width / 2), Math.floor(height / 2));
  if (r < 1) return [{ x: 0, y: 0, width, height }];
  const rects = [{ x: 0, y: r, width, height: height - r * 2 }];
  for (let y = 0; y < r; y++) {
    const inset = Math.round(r - Math.sqrt(r * r - (r - y - 0.5) ** 2));
    rects.push({ x: inset, y, width: width - inset * 2, height: 1 });
    rects.push({ x: inset, y: height - y - 1, width: width - inset * 2, height: 1 });
  }
  return rects;
}
function attachWindowShape(win) {
  if (process.platform !== 'win32') return;
  const update = () => {
    if (win.isDestroyed()) return;
    try {
      const [width, height] = win.getSize();
      win.setShape(win.isMaximized() || win.isFullScreen() ? [] : roundedWindowRects(width, height));
    } catch (error) { console.warn('[Sakhi] Window shape unavailable:', error.message); }
  };
  for (const event of ['ready-to-show', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(event, update);
}
module.exports = { roundedWindowRects, attachWindowShape };
