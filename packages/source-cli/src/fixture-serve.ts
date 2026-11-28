import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

// 1x1 transparent PNG: stands in for every cover and page image of the example site.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const TYPES: Record<string, string> = { '.json': 'application/json', '.gz': 'application/gzip', '.zip': 'application/zip', '.png': 'image/png' };

/**
 * Serves a built repository (see `buildIndex`) and a tiny example site over plain http, for a device test with a
 * DEBUG-only FixtureOverride (amendments F). Anything under `/site/` answers with a 1x1 PNG. Not for production use:
 * it never serves anything outside `repoDir`.
 */
export async function fixtureServe(opts: { repoDir: string; port: number; host?: string }): Promise<{ port: number; close(): Promise<void> }> {
  const root = resolve(opts.repoDir);
  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (pathname.startsWith('/site/')) {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PIXEL.length });
      res.end(req.method === 'HEAD' ? undefined : PIXEL);
      return;
    }
    const file = resolve(join(root, pathname));
    if (!(file === root || file.startsWith(root + sep)) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host ?? '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('fixture server has no port');
  return {
    port: addr.port,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
