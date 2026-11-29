// Dev tool, not shipped: builds a signed demo repository from the SDK's network example source and serves it together
// with the fake website that source scrapes, so a phone running a DEBUG build can add the repository and read.
//
//   pnpm tsx scripts/demo-server.ts [port]
//
// The signing key is created once under ~/.ostrel-demo (outside the repository, never committed) so that restarting the
// server keeps the same repository key; a changed key would (correctly) be flagged by the app.
// The phone reaches this server through the DEBUG-only launch argument `-ostrel-fixture <host>=<ip>:<port>`: core still
// asks for the fixture host on https port 443, and the DEBUG network plugin sends that one host here over plain http.
import { createReadStream, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces, homedir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { buildIndex, keygen } from '../packages/source-cli/src/index';
import { demoImage } from './demo-images';
import { createFixtureSite, FIXTURE_HOST } from '../packages/source-sdk/examples/example-http-source/fixture-site';

const port = Number(process.argv[2] ?? 8080);
const root = new URL('..', import.meta.url).pathname;
const keyFile = join(homedir(), '.ostrel-demo', 'repo.key');
mkdirSync(join(homedir(), '.ostrel-demo'), { recursive: true });
if (!existsSync(keyFile)) keygen(keyFile);

// A fixed folder: the bundler writes source paths into the code, so a random folder would change the package (and its
// hash) on every start and the phone's saved catalog would stop matching.
const work = join(homedir(), '.ostrel-demo', 'work');
rmSync(work, { recursive: true, force: true });
const packagesDir = join(work, 'packages');
const outDir = join(work, 'repo');
cpSync(join(root, 'packages/source-sdk/examples/example-http-source'), join(packagesDir, 'example-http-source'), {
  recursive: true,
  filter: (src) => !src.endsWith('fixture-site.ts'),
});
// The example imports the SDK by a relative path; point it at the SDK's real location from the temporary copy.
const entry = join(packagesDir, 'example-http-source', 'index.ts');
writeFileSync(entry, readFileSync(entry, 'utf8').replaceAll("'../../src/", `'${join(root, 'packages/source-sdk/src')}/`));
const built = await buildIndex({ packagesDir, keyFile, outDir, name: 'Demo repository' });

const site = createFixtureSite();
const TYPES: Record<string, string> = { '.json': 'application/json', '.gz': 'application/gzip', '.zip': 'application/zip' };

const server = createServer((req, res) => {
  void (async () => {
    const pathAndQuery = req.url ?? '/';
    res.on('finish', () => console.log(`${new Date().toISOString().slice(11, 19)} ${req.method} ${pathAndQuery} -> ${res.statusCode}`));
    const pathname = decodeURIComponent(new URL(pathAndQuery, 'http://x').pathname);
    const file = resolve(join(outDir, pathname));
    if ((req.method === 'GET' || req.method === 'HEAD') && file.startsWith(outDir + sep) && existsSync(file) && statSync(file).isFile()) {
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size });
      if (req.method === 'HEAD') res.end();
      else createReadStream(file).pipe(res);
      return;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
    const reply = await site.handle({ method: req.method ?? 'GET', pathAndQuery, headers });
    // The fake site's images are 1x1 transparent pixels; swap in visible ones (the site's own checks already ran).
    // Pages and covers live at new paths (img2, covers2) so images a phone cached earlier from the old paths cannot show.
    const pageNo = /^\/img2\/(\d+)\.png$/.exec(pathname);
    const cover = /^\/covers2\/([a-z]+)\.png$/.exec(pathname);
    if (pageNo || cover) {
      const png = pageNo ? demoImage(Number(pageNo[1]), 800, 1200) : demoImage(cover![1]!.length, 300, 450);
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length });
      res.end(png);
      return;
    }
    if (reply.status === 200 && (reply.headers['content-type'] ?? []).join().includes('text/html')) {
      const html = Buffer.from(reply.body).toString('utf8').replaceAll('data-src="/img/', 'data-src="/img2/').replaceAll('src="/covers/', 'src="/covers2/');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html) });
      res.end(html);
      return;
    }
    res.writeHead(reply.status, Object.fromEntries(Object.entries(reply.headers).map(([k, v]) => [k, v.join(', ')])));
    res.end(Buffer.from(reply.body));
  })().catch(() => {
    res.writeHead(500).end();
  });
});

server.listen(port, '0.0.0.0', () => {
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  console.log(`demo server on port ${port}; LAN address ${lan ?? '(none found)'}`);
  console.log(`1. launch the app with:  -ostrel-fixture ${FIXTURE_HOST}=${lan ?? '<mac-ip>'}:${port}`);
  console.log(`2. in the app, Browse > Repositories > Add, and type:  https://${FIXTURE_HOST}/${built.catalog}`);
  console.log('Ctrl+C stops the server.');
});
