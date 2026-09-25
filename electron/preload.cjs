const { contextBridge, ipcRenderer } = require('electron');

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
  /** Widget: send a typed message to the conversation. */
  widgetChat: (text) => ipcRenderer.send('widget:chat', String(text ?? '')),
  /** Widget: close the voice session. */
  dismissWidget: () => ipcRenderer.send('widget:dismiss'),
  /** Main window: messages typed into the widget. */
  onWidgetChat: (fn) => {
    const h = (_e, text) => fn(text);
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
});
