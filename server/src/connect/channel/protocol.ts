/**
 * Sakhi Secure Channel, version 1 — the wire format.
 *
 * THIS FILE EXISTS TWICE, byte for byte: server/src/connect/channel/protocol.ts
 * and src/connect/secure/protocol.ts. The server and the phone are separate
 * TypeScript projects; a test fails if the two copies differ.
 *
 * ── Why not TLS ─────────────────────────────────────────────────────
 * The phone is a WebView talking to a desktop on a private address. A
 * desktop cannot hold a certificate a phone would trust, and page script
 * cannot inspect or pin a certificate, so HTTPS here would mean either
 * accepting any self-signed certificate (no authentication at all) or
 * native pinning code this project cannot exercise. Instead the same
 * guarantees are built from standard WebCrypto primitives, in code that runs
 * unchanged — and is tested — in Node and in the WebView's Chromium.
 *
 * ── What it provides ────────────────────────────────────────────────
 * Peer authentication  The phone learns the desktop's static P-256 public
 *                      key out of band, from the pairing QR (or by comparing
 *                      its fingerprint with the desktop's screen). Only the
 *                      holder of the matching private key can finish the
 *                      handshake; the phone sends nothing else until it has.
 * Confidentiality,     Every message after the handshake is AES-256-GCM
 * integrity            under keys from HKDF-SHA-256 over two ECDH results:
 *                      ephemeral–static (authenticates the desktop) and
 *                      ephemeral–ephemeral (forward secrecy: the desktop's
 *                      long-term key leaking later does not open old traffic).
 * Replay protection    Each record carries a sequence number that is also
 *                      its nonce and is bound into the tag; the receiver
 *                      accepts each number once. A response is bound to the
 *                      request it answers.
 *
 * The phone authenticates itself as before — its device token — but now
 * inside the channel, where nobody on the network can read it.
 */

export const SC = 'sakhi-sc/1';
const subtle = () => globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export const utf8 = { enc: (s: string) => te.encode(s), dec: (b: Uint8Array) => td.decode(b) };

export const b64u = {
  enc(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(text: string): Uint8Array {
    const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const u64 = (n: number): Uint8Array => {
  const b = new Uint8Array(8);
  const v = new DataView(b.buffer);
  v.setUint32(0, Math.floor(n / 0x100000000));
  v.setUint32(4, n >>> 0);
  return b;
};
const readU64 = (b: Uint8Array, at: number): number => {
  const v = new DataView(b.buffer, b.byteOffset + at, 8);
  return v.getUint32(0) * 0x100000000 + v.getUint32(4);
};
export const seqBytes = u64;

/* ─── KEYS ──────────────────────────────────────────────────────────── */

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;

/** `extractable` only for the desktop's long-term key, which has to be saved. */
export const newKeyPair = (extractable = false): Promise<CryptoKeyPair> =>
  subtle().generateKey(CURVE, extractable, ['deriveBits']) as Promise<CryptoKeyPair>;

export const publicRaw = async (key: CryptoKey): Promise<Uint8Array> => new Uint8Array(await subtle().exportKey('raw', key));

/** Imports a peer's public key. WebCrypto rejects a point that is not on the curve. */
export async function importPublic(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error('not a P-256 public key');
  return subtle().importKey('raw', raw as BufferSource, CURVE, true, []);
}

export const exportPrivate = async (key: CryptoKey): Promise<Uint8Array> => new Uint8Array(await subtle().exportKey('pkcs8', key));
export const importPrivate = (pkcs8: Uint8Array): Promise<CryptoKey> =>
  subtle().importKey('pkcs8', pkcs8 as BufferSource, CURVE, true, ['deriveBits']);

const ecdh = async (mine: CryptoKey, theirs: CryptoKey): Promise<Uint8Array> =>
  new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: theirs }, mine, 256));

const sha256 = async (data: Uint8Array): Promise<Uint8Array> => new Uint8Array(await subtle().digest('SHA-256', data as BufferSource));

/**
 * What a person compares: 100 bits of the key's hash, as five groups of four.
 * Long enough that a second key cannot be ground out to match it.
 */
export async function fingerprint(pub: Uint8Array): Promise<string> {
  const h = await sha256(concat(utf8.enc(`${SC} fingerprint`), pub));
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // Crockford base32: no I, L, O or U
  let bits = 0, acc = 0, out = '';
  for (let i = 0; out.length < 20; i++) {
    acc = (acc << 8) | h[i]; bits += 8;
    while (bits >= 5 && out.length < 20) { out += A[(acc >> (bits - 5)) & 31]; bits -= 5; }
    acc &= (1 << bits) - 1;
  }
  return out.match(/.{4}/g)!.join('-');
}

export interface SessionKeys { c2s: CryptoKey; s2c: CryptoKey; sid: Uint8Array }

/**
 * Both sides arrive here with the same two secrets and the same three public
 * keys, or they do not arrive at the same keys.
 *   es  ephemeral(phone) × static(desktop)
 *   ee  ephemeral(phone) × ephemeral(desktop)
 */
async function sessionKeys(es: Uint8Array, ee: Uint8Array, S: Uint8Array, E: Uint8Array, F: Uint8Array): Promise<SessionKeys> {
  const salt = await sha256(concat(utf8.enc(SC), S, E, F));
  const ikm = await subtle().importKey('raw', concat(es, ee) as BufferSource, 'HKDF', false, ['deriveBits']);
  const okm = new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: utf8.enc(`${SC} keys`) as BufferSource }, ikm, 80 * 8));
  const aes = (raw: Uint8Array) => subtle().importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { c2s: await aes(okm.slice(0, 32)), s2c: await aes(okm.slice(32, 64)), sid: okm.slice(64, 80) };
}

/** The phone's side: it knows the desktop's static key in advance. */
export async function clientKeys(ePriv: CryptoKey, E: Uint8Array, S: Uint8Array, F: Uint8Array): Promise<SessionKeys> {
  return sessionKeys(await ecdh(ePriv, await importPublic(S)), await ecdh(ePriv, await importPublic(F)), S, E, F);
}

/** The desktop's side: it holds the static private key. */
export async function serverKeys(sPriv: CryptoKey, fPriv: CryptoKey, S: Uint8Array, E: Uint8Array, F: Uint8Array): Promise<SessionKeys> {
  const e = await importPublic(E);
  return sessionKeys(await ecdh(sPriv, e), await ecdh(fPriv, e), S, E, F);
}

/* ─── RECORDS ───────────────────────────────────────────────────────── */

export const T = {
  CONFIRM: 0, REQUEST: 1, RESPONSE: 2, STREAM_DATA: 3, STREAM_END: 4,
  WS_OPEN: 5, WS_TEXT: 6, WS_BINARY: 7, WS_OPENED: 8, WS_CLOSE: 9,
} as const;

export type Dir = 'c' | 's';
const nonce = (dir: Dir, seq: number) => concat(new Uint8Array([dir === 'c' ? 1 : 2, 0, 0, 0]), u64(seq));
const aad = (sid: Uint8Array, type: number, seq: number, bind: Uint8Array) => concat(utf8.enc('sc1'), sid, new Uint8Array([type]), u64(seq), bind);

/** type(1) ‖ seq(8) ‖ AES-256-GCM(ciphertext ‖ tag). The sequence number is the nonce and is authenticated. */
export async function seal(key: CryptoKey, dir: Dir, sid: Uint8Array, seq: number, type: number, bind: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: nonce(dir, seq) as BufferSource, additionalData: aad(sid, type, seq, bind) as BufferSource }, key, plaintext as BufferSource);
  return concat(new Uint8Array([type]), u64(seq), new Uint8Array(ct));
}

/** Throws unless the record was made with this key, for this session, direction, type, sequence number and binding. */
export async function open(key: CryptoKey, dir: Dir, sid: Uint8Array, bind: Uint8Array, record: Uint8Array): Promise<{ type: number; seq: number; plaintext: Uint8Array }> {
  if (record.length < 9 + 16) throw new Error('short record');
  const type = record[0];
  const seq = readU64(record, 1);
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: nonce(dir, seq) as BufferSource, additionalData: aad(sid, type, seq, bind) as BufferSource }, key, record.subarray(9) as BufferSource);
  return { type, seq, plaintext: new Uint8Array(pt) };
}

/** Accepts each sequence number once. Numbers may arrive out of order, within a window. */
export class ReplayWindow {
  private max = 0;
  private seen = new Set<number>();
  constructor(private size = 4096) {}
  accept(seq: number): boolean {
    if (!Number.isSafeInteger(seq) || seq < 1) return false;
    if (seq <= this.max - this.size || this.seen.has(seq)) return false;
    this.seen.add(seq);
    if (seq > this.max) this.max = seq;
    if (this.seen.size > this.size * 2) for (const s of this.seen) if (s <= this.max - this.size) this.seen.delete(s);
    return true;
  }
}

/** A JSON header and an optional binary body in one plaintext: u32 length ‖ header ‖ body. */
export function pack(header: unknown, body?: Uint8Array): Uint8Array {
  const h = utf8.enc(JSON.stringify(header));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, h.length);
  return concat(len, h, body ?? new Uint8Array(0));
}

export function unpack<H>(plaintext: Uint8Array): { header: H; body: Uint8Array } {
  if (plaintext.length < 4) throw new Error('short envelope');
  const n = new DataView(plaintext.buffer, plaintext.byteOffset, 4).getUint32(0);
  if (n > plaintext.length - 4) throw new Error('bad envelope');
  return { header: JSON.parse(utf8.dec(plaintext.subarray(4, 4 + n))) as H, body: plaintext.subarray(4 + n) };
}

export const CONFIRM_TEXT = `${SC} ok`;
