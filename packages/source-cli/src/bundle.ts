import { build } from 'esbuild';
import { CliError } from './errors';

/**
 * Bundles a TypeScript or JavaScript source into the package `index.js`: one ES module whose default export is the
 * source (what the sandbox evaluates). Type imports vanish; any runtime import is inlined.
 */
export async function bundleModule(entryFile: string): Promise<string> {
  try {
    const out = await build({ entryPoints: [entryFile], bundle: true, format: 'esm', target: 'es2020', write: false, logLevel: 'silent' });
    const file = out.outputFiles[0];
    if (!file) throw new CliError('the bundler produced no output');
    return file.text;
  } catch (e) {
    if (e instanceof CliError) throw e;
    const errors = (e as { errors?: { text: string; location?: { file: string; line: number } | null }[] }).errors;
    if (errors?.length) {
      throw new CliError(errors.map((x) => (x.location ? `${x.location.file}:${x.location.line}: ${x.text}` : x.text)).join('\n'));
    }
    throw e;
  }
}
