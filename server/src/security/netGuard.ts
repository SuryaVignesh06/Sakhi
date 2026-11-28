import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import type { LookupFunction } from 'node:net';

/**
 * Fetching a page the server itself will read, without reaching this machine
 * or its network.
 *
 * A URL check alone is not enough: "localhost." or a name like
 * 127.0.0.1.nip.io resolves to loopback, a public page can redirect to
 * http://127.0.0.1:11434/, and a name can resolve to a public address when it
 * is checked and a private one a moment later when it is used. So the check
 * is made where the connection is made — on every address the name resolves
 * to, at connect time, for every hop of a redirect chain — and a literal
 * address in the URL is checked the same way.
 */

export class DestinationBlocked extends Error {
  readonly code = 'DESTINATION_BLOCKED';
  constructor(message = 'Addresses on this computer or the local network cannot be fetched.') { super(message); this.name = 'DestinationBlocked'; }
}

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) {
  blocked.addSubnet(a, p, 'ipv4');
}
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32]] as const) {
  blocked.addSubnet(a, p, 'ipv6');
}

/* For tests only: one loopback address stands in for "a public server", so a
   redirect from it can be followed to a real local fixture. */
let publicForTest: string | null = null;
export function _treatAsPublicForTest(ip: string | null) { publicForTest = ip; }

/** True for an address that is this machine, the local network, link-local, multicast or reserved. */
export function isBlockedAddress(raw: string): boolean {
  let ip = String(raw).trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (publicForTest && ip === publicForTest) return false;
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  if (!net.isIPv6(ip)) return true;                              // not an address: nothing to trust
  /* The URL parser writes every IPv6 form the same way, so an IPv4 address
     tucked inside one (::ffff:127.0.0.1, ::ffff:7f00:1, ::127.0.0.1) is found. */
  try { ip = new URL(`http://[${ip}]/`).hostname.replace(/^\[|\]$/g, ''); } catch { return true; }
  const mapped = ip.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
  }
  return blocked.check(ip, 'ipv6');
}

/** Resolves a name and refuses it if ANY address it resolves to is blocked. Used by the socket itself. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return (callback as (e: Error) => void)(err);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some((a) => isBlockedAddress(a.address))) {
      return (callback as (e: Error) => void)(new DestinationBlocked());
    }
    if ((options as { all?: boolean }).all) return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    (callback as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family);
  });
};

export interface GuardedResponse {
  ok: boolean;
  status: number;
  /** Where the body actually came from, after redirects. */
  url: string;
  headers: { get(name: string): string | null };
  text: string;
}

const MAX_REDIRECTS = 5;

function once(target: URL, headers: Record<string, string>, signal: AbortSignal | undefined, maxBytes: number): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const host = target.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isBlockedAddress(host)) return reject(new DestinationBlocked());
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(target, {
      method: 'GET', headers: { 'Accept-Encoding': 'gzip, deflate, br', ...headers }, lookup: guardedLookup, signal,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); return; }
        chunks.push(c);
      });
      res.on('error', reject);
      res.on('close', () => {
        let body = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        try {
          if (enc.includes('br')) body = zlib.brotliDecompressSync(body);
          else if (enc.includes('gzip')) body = zlib.gunzipSync(body);
          else if (enc.includes('deflate')) body = zlib.inflateSync(body);
        } catch { /* a truncated body: keep what arrived */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
    });
    req.on('error', (e) => reject(e instanceof DestinationBlocked || (e as { cause?: unknown }).cause instanceof DestinationBlocked ? new DestinationBlocked() : e));
    req.end();
  });
}

/**
 * GET a public web page. Every hop of a redirect is checked again — scheme,
 * literal address, and the addresses its name resolves to at connect time.
 */
export async function guardedFetch(url: string, opts: { headers?: Record<string, string>; signal?: AbortSignal; maxBytes?: number } = {}): Promise<GuardedResponse> {
  let target: URL;
  try { target = new URL(url); } catch { throw new DestinationBlocked('That is not a valid web address.'); }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new DestinationBlocked(`Only http and https addresses can be fetched, not ${target.protocol}`);
    if (target.username || target.password) throw new DestinationBlocked('Addresses with embedded credentials cannot be fetched.');
    const r = await once(target, opts.headers ?? {}, opts.signal, opts.maxBytes ?? 8 * 1024 * 1024);
    const location = r.headers.location;
    if (r.status >= 300 && r.status < 400 && location) {
      target = new URL(String(location), target);
      continue;
    }
    const headers = r.headers;
    return {
      ok: r.status >= 200 && r.status < 300, status: r.status, url: target.toString(),
      headers: { get: (name: string) => { const v = headers[name.toLowerCase()]; return v === undefined ? null : Array.isArray(v) ? v.join(', ') : String(v); } },
      text: r.body.toString('utf8'),
    };
  }
  throw new Error('Too many redirects.');
}
