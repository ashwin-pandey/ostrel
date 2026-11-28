import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { buildIndex } from './index-build';
import { CliError } from './errors';
import { fixtureServe } from './fixture-serve';
import { keygen, loadKeyPair } from './keygen';
import { newSource } from './new';
import { pack } from './pack';
import { sign } from './sign';
import { stageSource } from './source-dir';
import { formatReport, testSource } from './test';

const USAGE = `ostrel-source: author, test, sign and serve source packages

  new <dir> <id>                       create a starter source (id like com.example.mysource)
  test <dir>                           run every method in the sandbox against fixtures/http.json
  pack <dir> [--out file.zip]          bundle and zip a source directory, print its sha256
  keygen <keyfile>                     create a signing key (never overwrites)
  sign <dir> --key <keyfile>           print the signature for the packed source
  index <packagesDir> --key <keyfile> --out <dir> --name <name> [--gzip] [--host <h>]...
                                       build a signed repository (catalog.json and pkg/)
  fixture-serve <repoDir> [--port n]   serve a built repository over plain http (device tests only)`;

type Out = (line: string) => void;

/** Runs one command; returns the process exit code. */
export async function main(argv: string[], out: Out, err: Out): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'new': {
        const [dir, id] = rest;
        if (!dir || !id) throw new CliError('usage: new <dir> <id>');
        newSource(dir, id);
        out(`created ${dir}. Next: ostrel-source test ${dir}`);
        return 0;
      }
      case 'test': {
        const [dir] = rest;
        if (!dir) throw new CliError('usage: test <dir>');
        const report = await testSource(dir);
        formatReport(report).forEach(out);
        return report.ok ? 0 : 1;
      }
      case 'pack': {
        const { positionals, values } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: 'string' } } });
        const [dir] = positionals;
        if (!dir) throw new CliError('usage: pack <dir> [--out file.zip]');
        const staged = await stageSource(dir);
        try {
          const built = pack(staged.dir);
          if (values.out) writeFileSync(values.out, built.zip);
          out(`sha256 ${built.sha256}`);
        } finally {
          staged.cleanup();
        }
        return 0;
      }
      case 'keygen': {
        const [file] = rest;
        if (!file) throw new CliError('usage: keygen <keyfile>');
        const k = keygen(file);
        out(`private key written to ${file} (keep it secret, never commit it)`);
        out(`publicKey  ${k.publicKeyB64}`);
        out(`signingKey ${k.signingKey}`);
        return 0;
      }
      case 'sign': {
        const { positionals, values } = parseArgs({ args: rest, allowPositionals: true, options: { key: { type: 'string' } } });
        const [dir] = positionals;
        if (!dir || !values.key) throw new CliError('usage: sign <dir> --key <keyfile>');
        const keys = loadKeyPair(values.key);
        const staged = await stageSource(dir);
        try {
          const built = pack(staged.dir);
          const m = built.manifest as { id: string; version: number };
          out(`sha256    ${built.sha256}`);
          out(`signature ${sign(keys.privateKey, m.id, m.version, built.sha256)}`);
        } finally {
          staged.cleanup();
        }
        return 0;
      }
      case 'index': {
        const { positionals, values } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { key: { type: 'string' }, out: { type: 'string' }, name: { type: 'string' }, gzip: { type: 'boolean' }, host: { type: 'string', multiple: true } },
        });
        const [dir] = positionals;
        if (!dir || !values.key || !values.out || !values.name) throw new CliError('usage: index <packagesDir> --key <keyfile> --out <dir> --name <name> [--gzip] [--host <h>]...');
        const built = await buildIndex({ packagesDir: dir, keyFile: values.key, outDir: values.out, name: values.name, gzip: values.gzip, hosts: values.host });
        out(`wrote ${built.files.length} files to ${values.out} (catalog: ${built.catalog})`);
        return 0;
      }
      case 'fixture-serve': {
        const { positionals, values } = parseArgs({ args: rest, allowPositionals: true, options: { port: { type: 'string' } } });
        const [dir] = positionals;
        if (!dir) throw new CliError('usage: fixture-serve <repoDir> [--port n]');
        const server = await fixtureServe({ repoDir: dir, port: values.port ? Number(values.port) : 8080 });
        out(`serving ${dir} on http://127.0.0.1:${server.port}/ (plain http, device tests only). Ctrl-C to stop.`);
        await new Promise<void>(() => undefined);
        return 0;
      }
      case undefined:
      case 'help':
      case '--help':
        out(USAGE);
        return command === undefined ? 1 : 0;
      default:
        err(`unknown command "${command}"\n${USAGE}`);
        return 1;
    }
  } catch (e) {
    err(e instanceof CliError ? e.message : `unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return 1;
  }
}
