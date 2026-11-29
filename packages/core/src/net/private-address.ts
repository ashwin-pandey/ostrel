// Address classification for the network boundary. The Swift AddressPolicy and the Node adapter must agree with this
// file row for row: shared/fixtures/private-addresses.json is the table all of them run.

function parseV4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const out = m.slice(1).map(Number);
  return out.every((n) => n <= 255) ? out : null;
}

function parseV6(input: string): number[] | null {
  if (!/^[0-9a-fA-F:.]+$/.test(input) || !input.includes(':')) return null;
  let s = input;
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    const v4 = parseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(((v4[0] as number) << 8) | (v4[1] as number)), (((v4[2] as number) << 8) | (v4[3] as number))];
    s = s.slice(0, lastColon + 1) + '0:0';
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = groups(halves[0] as string);
  const rest = halves.length === 2 ? groups(halves[1] as string) : [];
  if (halves.length === 1 ? head.length !== 8 : head.length + rest.length > 7) return null;
  const all = halves.length === 1 ? head : [...head, ...Array<string>(8 - head.length - rest.length).fill('0'), ...rest];
  const words = all.map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (words.some(Number.isNaN)) return null;
  if (tail.length === 2) words.splice(6, 2, ...tail);
  return words.flatMap((w) => [w >> 8, w & 0xff]);
}

function privateV4(b: readonly number[]): boolean {
  const [a = 0, c = 0, d = 0] = b;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 ||
    a === 127 ||
    (a === 100 && c >= 64 && c <= 127) || // CGNAT 100.64.0.0/10
    (a === 169 && c === 254) ||
    (a === 172 && c >= 16 && c <= 31) ||
    (a === 192 && c === 0 && d === 0) || // 192.0.0.0/24
    (a === 192 && c === 168) ||
    (a === 198 && (c === 18 || c === 19)) || // 198.18.0.0/15
    (a === 192 && c === 88 && d === 99) || // 192.88.99.0/24 (6to4 relay anycast, deprecated)
    (a === 192 && c === 0 && d === 2) || // 192.0.2.0/24 (documentation)
    (a === 198 && c === 51 && d === 100) || // 198.51.100.0/24 (documentation)
    (a === 203 && c === 0 && d === 113) || // 203.0.113.0/24 (documentation)
    a >= 224 // multicast 224/4, reserved 240/4, broadcast
  );
}

/** True when `ip` must never be contacted. Anything that does not parse as an address counts as private (fail closed). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = parseV4(ip);
  if (v4) return privateV4(v4);
  const b = parseV6(ip);
  if (!b) return true;
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return privateV4(b.slice(12)); // ::ffff:a.b.c.d
  if (zero(0, 12)) return privateV4(b.slice(12)); // ::, ::1 and the deprecated IPv4-compatible form
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return privateV4(b.slice(12)); // 64:ff9b::/96 (NAT64)
  if (b[0] === 0x20 && b[1] === 0x02) return privateV4(b.slice(2, 6)); // 2002::/16 (6to4)
  if (((b[0] as number) & 0xfe) === 0xfc) return true; // fc00::/7
  if (b[0] === 0xfe && ((b[1] as number) & 0xc0) === 0x80) return true; // fe80::/10
  if (b[0] === 0xff) return true; // ff00::/8
  if (b[0] === 0xfe && ((b[1] as number) & 0xc0) === 0xc0) return true; // fec0::/10 (site-local, deprecated but still routed on some networks)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true; // 2001::/32 (Teredo: embeds an IPv4 server and client)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // 2001:db8::/32 (documentation)
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0 && b[5] === 1) return true; // 64:ff9b:1::/48 (local-use NAT64)
  if (b[0] === 0x01 && b[1] === 0 && zero(2, 8)) return true; // 100::/64 (discard-only)
  return false;
}
