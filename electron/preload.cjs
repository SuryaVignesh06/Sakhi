const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * The only bridge between the renderer and the main process.
 *
 * Deliberately narrow: it exposes named commands, never `ipcRenderer` itself,
 * so a compromised page cannot reach arbitrary channels. The app previously
 * had no preload at all, which is why nothing in the UI could ask for a
 * desktop-level window.
 */
contextBridge.exposeInMainWorld('sakhi', {
  /** Show the floating desktop widget in a screen corner. */
  showWidget: () => ipcRenderer.invoke('widget:show'),
  hideWidget: () => ipcRenderer.invoke('widget:hide'),
  /** Push the current call state into the widget. */
  updateWidget: (state) => ipcRenderer.send('widget:update', state),
  /** The widget subscribes to those updates. */
  onWidgetState: (fn) => {
    const h = (_e, s) => fn(s);
    ipcRenderer.on('widget:state', h);
    return () => ipcRenderer.removeListener('widget:state', h);
  },
  /** True only inside the widget window. */
  isWidget: () => ipcRenderer.invoke('widget:is'),
  /** Widget: the pointer is over the card (clickable) or not (click-through). */
  setWidgetInteractive: (on) => ipcRenderer.send('widget:interactive', Boolean(on)),
  /** Widget: move the window by a pointer delta while the grip is dragged. */
  dragWidget: (dx, dy) => ipcRenderer.send('widget:drag', Number(dx) || 0, Number(dy) || 0),
  /** The island was dropped; `rect` is where it is drawn in its window. */
  dragWidgetEnd: (rect) => ipcRenderer.send('widget:dragEnd', rect),
  /** Which side of the screen the island sits on: { h, v }. */
  onWidgetSide: (fn) => {
    const h = (_e, side) => fn(side);
    ipcRenderer.on('widget:side', h);
    return () => ipcRenderer.removeListener('widget:side', h);
  },
  /** Widget: send a typed message to the conversation. */
  widgetChat: (text, files) => ipcRenderer.send('widget:chat', String(text ?? ''), files),
  openBrowserHelperSetup: () => ipcRenderer.invoke('browser:helperSetup'),
  /** Widget: close the voice session. */
  dismissWidget: () => ipcRenderer.send('widget:dismiss'),
  /** Widget: a snapshot of the screen behind it, which it blurs into its glass. */
  onWidgetBackdrop: (fn) => {
    const h = (_e, b) => fn(b);
    ipcRenderer.on('widget:backdrop', h);
    return () => ipcRenderer.removeListener('widget:backdrop', h);
  },
  /** Widget: the user clicked into the chat box to type — stop listening. */
  widgetTyping: () => ipcRenderer.send('widget:typing'),
  /** Main window: the widget switched to typing. */
  onWidgetTyping: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:typing', h);
    return () => ipcRenderer.removeListener('widget:typing', h);
  },
  /** Widget: the pause button — "I'm done talking", send it now. */
  widgetFinish: () => ipcRenderer.send('widget:finish'),
  /** Main window: the widget's pause was pressed. */
  onWidgetFinish: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:finish', h);
    return () => ipcRenderer.removeListener('widget:finish', h);
  },
  /** Widget: the stop button while Sakhi speaks — cut her off, keep listening. */
  widgetStop: () => ipcRenderer.send('widget:stop'),
  /** Main window: the widget's stop was pressed. */
  onWidgetStop: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:stop', h);
    return () => ipcRenderer.removeListener('widget:stop', h);
  },
  /** Widget: the Voice button — go back to listening. */
  widgetVoice: () => ipcRenderer.send('widget:voice'),
  /** Main window: the widget asked to listen again. */
  onWidgetVoice: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:voice', h);
    return () => ipcRenderer.removeListener('widget:voice', h);
  },
  /** Main window: messages typed into the widget. */
  onWidgetChat: (fn) => {
    const h = (_e, text, files) => fn(text, files);
    ipcRenderer.on('widget:chat', h);
    return () => ipcRenderer.removeListener('widget:chat', h);
  },
  /** Main window: the widget was dismissed. */
  onWidgetDismiss: (fn) => {
    const h = () => fn();
    ipcRenderer.on('widget:dismiss', h);
    return () => ipcRenderer.removeListener('widget:dismiss', h);
  },
  
  /** Subscribe to global hotkey toggle */
  onToggleVoice: (fn) => {
    const h = () => fn();
    ipcRenderer.on('shortcut:toggle-voice', h);
    return () => ipcRenderer.removeListener('shortcut:toggle-voice', h);
  },

  /**
   * Get out of the way: minimise the app and hand presence to the widget.
   *
   * Called when Sakhi opens something the user actually wants to look at.
   * Launching a browser behind a maximised window is indistinguishable from
   * not launching it at all.
   */
  standDown: () => ipcRenderer.invoke('window:standDown'),
  /** Come back to the front. */
  restore: () => ipcRenderer.invoke('window:restore'),
  /** Open the app, or minimise it when it is already in front. */
  toggleApp: () => ipcRenderer.invoke('window:toggle'),

  /** Screen-edge glow window: what Sakhi is doing on the screen right now. */
  onGlowState: (fn) => {
    let received = false;
    let active = true;
    const h = (_e, s) => { received = true; if (active) fn(s); };
    ipcRenderer.on('glow:state', h);
    // did-finish-load can precede React's effect; replay the current state
    // after subscribing so the first reading/acting event is never lost.
    ipcRenderer.invoke('glow:getState').then(s => { if (active && !received) fn(s); }).catch(() => {});
    return () => { active = false; ipcRenderer.removeListener('glow:state', h); };
  },

  /**
   * Where a picked or dropped file lives on disk. The renderer only ever sees
   * a File object; the agent needs the path to open, read or move it.
   */
  pathForFile: (file) => {
    try { return webUtils?.getPathForFile?.(file) || file?.path || ''; } catch { return ''; }
  },
});
