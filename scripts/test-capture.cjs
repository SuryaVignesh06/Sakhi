const { app, desktopCapturer, screen } = require('electron');
app.whenReady().then(async () => {
  try {
    const d = screen.getPrimaryDisplay();
    console.log('Primary display:', d.id, d.size);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 640, height: 360 } });
    console.log('Sources found:', sources.length, sources.map(s => ({ id: s.id, name: s.name, empty: s.thumbnail.isEmpty(), size: s.thumbnail.getSize() })));
  } catch (e) {
    console.error('Error:', e);
  }
  process.exit(0);
});
