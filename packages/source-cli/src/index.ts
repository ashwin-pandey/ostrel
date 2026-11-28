export const packageName = '@ostrel/source-cli';

export { bundleModule } from './bundle';
export { main } from './cli';
export { CliError } from './errors';
export { fixtureServe } from './fixture-serve';
export { buildIndex, type BuildIndexOptions } from './index-build';
export { keygen, loadKeyPair } from './keygen';
export { newSource, type NewSourceOptions } from './new';
export { pack } from './pack';
export { sign } from './sign';
export { stageSource, type Staged } from './source-dir';
export { formatReport, testSource, type MethodResult, type TestReport } from './test';
