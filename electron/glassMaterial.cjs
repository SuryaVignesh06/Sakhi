const os = require('node:os');
const supportsNativeGlass = () => process.platform === 'win32' && Number(os.release().split('.')[2]) >= 22621;

// Electron must create a material-capable backing surface. Setting acrylic only
// after construction leaves an opaque black surface on Windows.
function windowMaterialOptions({ rounded = false } = {}) {
  // DWM acrylic paints a rectangular backing even with a custom window region.
  // Rounded windows instead use the local desktop texture and renderer blur.
  if (rounded && process.platform === 'win32') return { frame: false, transparent: true, backgroundColor: '#00000000' };
  return supportsNativeGlass()
    ? { backgroundMaterial: 'acrylic', backgroundColor: '#00000000' }
    : { backgroundColor: '#080e1b' };
}

/** Native acrylic blurs other windows; renderer backdrop-filter only sees its page. */
function applyWindowMaterial(win, theme, nativeTheme, { rounded = false } = {}) {
  const supported = supportsNativeGlass();
  const glass = theme === 'glass' && supported;
  try {
    if (nativeTheme) nativeTheme.themeSource = theme === 'light' ? 'light' : 'dark';
    if (rounded && process.platform === 'win32') {
      win.setBackgroundColor('#00000000');
      return { nativeGlass: false, desktopGlass: theme === 'glass' };
    }
    // Clear the renderer backing before asking DWM to draw the material.
    win.setBackgroundColor(glass ? '#00000000' : theme === 'light' ? '#ffffff' : '#080e1b');
    if (supported) win.setBackgroundMaterial(glass ? 'acrylic' : 'none');
    return { nativeGlass: glass };
  } catch (error) {
    win.setBackgroundColor(theme === 'light' ? '#ffffff' : '#080e1b');
    console.warn('[Sakhi] Native glass unavailable:', error.message);
    return { nativeGlass: false };
  }
}
module.exports = { applyWindowMaterial, windowMaterialOptions };
