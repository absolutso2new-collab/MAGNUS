/**
 * Which web addresses the browser of Magnus may open. One checkpoint, like `authorizePath` for files: only http and https, no
 * addresses with a password, no local or internal names, no private, loopback, link-local or reserved IP addresses (checked on the
 * address itself, on every address the name resolves to, and by the caller again on every redirect and on the address a
 * connection really used). Pure code: the resolver is passed in, so tests never touch the network.
 */
import { isIP } from 'node:net';

export type WebDenyReason = 'invalid' | 'scheme' | 'credentials' | 'internal-name' | 'private-ip' | 'dns' | 'too-long';

export class WebDeniedError extends Error {
  readonly reason: WebDenyReason;
  constructor(reason: WebDenyReason, message: string) {
    super(message);
    this.name = 'WebDeniedError';
    this.reason = reason;
  }
}

export const MAX_URL_CHARS = 2048;

/** What the model and the owner are told: the same short sentence for every kind of internal address (nothing about the network is revealed). */
export const INTERNAL_DENIAL = 'Этот адрес относится к вашему компьютеру или внутренней сети: браузер Магнуса открывает только публичные сайты.';

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.intranet', '.lan', '.home', '.corp', '.private', '.home.arpa', '.test', '.invalid', '.example'];

function v4ToInt(ip: string): number | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) return undefined;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const v = Number(p);
    if (v > 255) return undefined;
    n = n * 256 + v;
  }
  return n;
}

const V4_BLOCKS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isPrivateV4(ip: string): boolean {
  const n = v4ToInt(ip);
  if (n === undefined) return true; // not an address we understand: refuse
  for (const [base, bits] of V4_BLOCKS) {
    const b = v4ToInt(base)!;
    const size = 2 ** (32 - bits);
    if (Math.floor(n / size) === Math.floor(b / size)) return true;
  }
  return false;
}

/** Expands an IPv6 text to eight 16-bit groups; undefined when it is not valid. */
function expandV6(raw: string): number[] | undefined {
  let text = raw.toLowerCase();
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  let tail: number[] = [];
  const dotted = text.lastIndexOf('.');
  if (dotted >= 0) {
    const colon = text.lastIndexOf(':');
    const n = v4ToInt(text.slice(colon + 1));
    if (n === undefined) return undefined;
    tail = [Math.floor(n / 65536), n % 65536];
    text = text.slice(0, colon + 1) + '0:0';
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const parse = (s: string): number[] | undefined => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  if (!head || !rest) return undefined;
  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return undefined;
    groups = [...head, ...new Array<number>(missing).fill(0), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return undefined;
  if (tail.length === 2) {
    groups[6] = tail[0]!;
    groups[7] = tail[1]!;
  }
  return groups;
}

const v4FromGroups = (hi: number, lo: number): string => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

function isPrivateV6(ip: string): boolean {
  const g = expandV6(ip);
  if (!g) return true;
  const allZeroTo = (k: number) => g.slice(0, k).every((x) => x === 0);
  if (allZeroTo(7) && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
  if (allZeroTo(5) && g[5] === 0xffff) return isPrivateV4(v4FromGroups(g[6]!, g[7]!)); // ::ffff:a.b.c.d (v4-mapped)
  if (allZeroTo(6)) return true; // ::a.b.c.d (v4-compatible, deprecated)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return true; // 64:ff9b::/96 (NAT64: reaches v4 hosts)
  if (g[0] === 0x2002) return true; // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (old)
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** True for any address that is not a normal public internet address. Text that is not an IP address counts as private (refused). */
export function isPrivateAddress(ip: string): boolean {
  const bare = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
  const kind = isIP(bare.includes('%') ? bare.slice(0, bare.indexOf('%')) : bare);
  if (kind === 4) return isPrivateV4(bare);
  if (kind === 6) return isPrivateV6(bare);
  return true;
}

/** Names that mean "this computer or an internal network" (and any name with no dot, which is an internal name). */
export function isInternalName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h === '' || h === 'localhost') return true;
  if (!h.includes('.')) return true;
  return INTERNAL_SUFFIXES.some((s) => h.endsWith(s));
}

/** Parses and checks everything that can be checked without the network. Throws WebDeniedError. */
export function parseWebUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.trim() === '') throw new WebDeniedError('invalid', 'Пустой адрес.');
  if (raw.length > MAX_URL_CHARS) throw new WebDeniedError('too-long', 'Адрес слишком длинный.');
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebDeniedError('invalid', 'Это не адрес сайта.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebDeniedError('scheme', 'Открываются только адреса http и https.');
  if (url.username !== '' || url.password !== '') throw new WebDeniedError('credentials', 'Адреса с именем и паролем не открываются.');
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new WebDeniedError('private-ip', INTERNAL_DENIAL);
  } else if (isInternalName(host)) {
    throw new WebDeniedError('internal-name', INTERNAL_DENIAL);
  }
  return url;
}

export type Resolver = (host: string) => Promise<readonly string[]>;

/** The full check: the address itself, then every address the name resolves to. */
export async function assertPublicUrl(raw: string, resolve: Resolver): Promise<URL> {
  const url = parseWebUrl(raw);
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(host)) return url;
  let addresses: readonly string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new WebDeniedError('dns', 'Адрес сайта не найден.');
  }
  if (addresses.length === 0) throw new WebDeniedError('dns', 'Адрес сайта не найден.');
  if (addresses.some((a) => isPrivateAddress(a))) throw new WebDeniedError('private-ip', INTERNAL_DENIAL);
  return url;
}

/** A real connection reported the address it used: the same rule as for the name. */
export function assertPublicConnection(ip: string | undefined): void {
  if (ip === undefined || ip === '') return; // not reported (cache, data: url): nothing to judge
  if (isPrivateAddress(ip)) throw new WebDeniedError('private-ip', INTERNAL_DENIAL);
}

/** The host to write in the journal and to show: the name only, no path or query. */
export function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().slice(0, 100);
  } catch {
    return '';
  }
}
