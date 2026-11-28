import { execFile } from 'node:child_process';

/**
 * Best effort: a Windows toast, so something is seen with Sakhi minimised or
 * closed to the tray. Never awaited and never an error — a notice that cannot
 * be shown must not change what it was about.
 */
export function toast(title: string, body: string) {
  if (process.platform !== 'win32' || process.env.SAKHI_NO_TOAST || process.env.NODE_TEST_CONTEXT) return;
  const esc = (s: string) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`).slice(0, 240);
  const xml = `<toast><visual><binding template="ToastGeneric"><text>${esc(title)}</text><text>${esc(body)}</text></binding></visual></toast>`;
  const script =
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;' +
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;' +
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument;' +
    `$x.LoadXml('${xml.replace(/'/g, "''")}');` +
    /* PowerShell's own app id: toasts need a registered one and this always is. */
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, () => {});
}
