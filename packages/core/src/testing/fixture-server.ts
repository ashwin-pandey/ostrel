// Node-only plain-http server on loopback for adapter and contract tests. Used with a FixtureOverride (amendments F),
// never reachable from production code paths.
import { createServer, type IncomingHttpHeaders } from 'node:http';

export type RecordedRequest = { method: string; path: string; headers: IncomingHttpHeaders; body: Uint8Array };
export type FixtureReply = { status?: number; headers?: Record<string, string | string[]>; body?: Uint8Array | string };
export type FixtureRoutes = Record<string, (req: RecordedRequest) => FixtureReply | Promise<FixtureReply>>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const BUILT_IN: FixtureRoutes = {
  '/echo': (req) => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(req.headers) }),
  '/redirect': (req) => ({ status: 302, headers: { location: new URL(req.path, 'http://x').searchParams.get('to') ?? '/' } }),
  '/big': (req) => ({ body: new Uint8Array(Math.max(0, Number(new URL(req.path, 'http://x').searchParams.get('bytes')) || 0)).fill(0x61) }),
  '/slow': async (req) => {
    await sleep(Number(new URL(req.path, 'http://x').searchParams.get('ms')) || 0);
    return { body: 'slow' };
  },
  '/echo-body': (req) => ({ headers: { 'content-type': 'application/octet-stream' }, body: req.body }),
  '/cookies': () => ({ headers: { 'set-cookie': ['a=1; Path=/', 'b=2; Path=/x'] }, body: 'cookies' }),
  '/status': (req) => ({ status: Number(new URL(req.path, 'http://x').searchParams.get('code')) || 200, body: '' }),
};

export async function startFixtureServer(
  routes: FixtureRoutes,
): Promise<{ port: number; close(): Promise<void>; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const recorded: RecordedRequest = { method: req.method ?? 'GET', path: req.url ?? '/', headers: req.headers, body: new Uint8Array(Buffer.concat(chunks)) };
      requests.push(recorded);
      const pathname = new URL(recorded.path, 'http://x').pathname;
      const handler = routes[pathname] ?? BUILT_IN[pathname];
      void (async () => {
        const reply: FixtureReply = handler ? await handler(recorded) : { status: 404, body: 'not found' };
        res.writeHead(reply.status ?? 200, reply.headers);
        res.end(typeof reply.body === 'string' ? reply.body : reply.body ? Buffer.from(reply.body) : undefined);
      })().catch(() => {
        res.destroy();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('fixture server has no port');
  return {
    port: addr.port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
