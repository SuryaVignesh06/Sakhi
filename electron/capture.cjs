// capture.js — Collapse island, wait 250ms, screen capture (SPEC B5, AGENTS.md rule 7)
const { desktopCapturer, screen } = require('electron');

async function captureScreen({ collapseIslandFn } = {}) {
  // 1. Collapse island to keep it out of the capture
  if (collapseIslandFn) {
    try {
      collapseIslandFn();
    } catch {}
  }

  // 2. Wait 250ms for window to hide
  await new Promise(r => setTimeout(r, 250));

  const primaryDisplay = screen.getPrimaryDisplay();
  const scale = primaryDisplay.scaleFactor || 1;
  const width = Math.round(primaryDisplay.bounds.width * scale);
  const height = Math.round(primaryDisplay.bounds.height * scale);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height }
  });

  const primarySource = sources[0];
  if (!primarySource) throw new Error('No screen source found');

  const pngBuffer = primarySource.thumbnail.toPNG();
  return {
    buffer: pngBuffer,
    base64: `data:image/png;base64,${pngBuffer.toString('base64')}`,
    width,
    height
  };
}

module.exports = { captureScreen };
