import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { atomicWrite } from './atomic.js';

const PREFIX = Buffer.from('SAKHI-DPAPI-1\n');
/** Windows CurrentUser DPAPI. Plaintext travels over stdin, never process args. */
export function dpapi(data: Buffer, decrypt = false): Buffer {
  if (process.platform !== 'win32') throw new Error('Secure credential storage requires Windows DPAPI. Use environment credentials on this platform.');
  const operation = decrypt ? 'Unprotect' : 'Protect';
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::${operation}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))`;
  try {
    return Buffer.from(execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      input: data.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 10_000,
      stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 2 * 1024 * 1024,
    }).trim(), 'base64');
  } catch { throw new Error('Windows protected credential storage is unavailable. Existing credentials were preserved.'); }
}

export class ProtectedStore {
  private cache?: Record<string, string>;
  constructor(private file: string,
    private legacy: (data: Buffer) => Buffer,
    private protect = dpapi) {}

  read(): Record<string, string> {
    if (this.cache) return { ...this.cache };
    let raw: Buffer;
    try { raw = fs.readFileSync(this.file); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw new Error('Credential vault cannot be read; refusing to overwrite it.'); }
    try {
      const modern = raw.subarray(0, PREFIX.length).equals(PREFIX);
      const data = modern ? this.protect(raw.subarray(PREFIX.length), true) : this.legacy(raw);
      const values: unknown = JSON.parse(data.toString('utf8'));
      if (!values || typeof values !== 'object' || Array.isArray(values) || Object.values(values).some(v => typeof v !== 'string')) throw new Error();
      if (!modern) this.write(values as Record<string, string>); // Publish only after successful decrypt AND protect.
      this.cache = values as Record<string, string>;
      return { ...this.cache };
    } catch { throw new Error('Credential vault cannot be decrypted or migrated. Existing credentials were preserved.'); }
  }

  write(values: Record<string, string>) {
    const encrypted = this.protect(Buffer.from(JSON.stringify(values)));
    atomicWrite(this.file, Buffer.concat([PREFIX, encrypted]));
    this.cache = { ...values };
  }
}
