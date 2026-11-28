export const packageName = '@ostrel/adapters-node';

export { defaultResolve, planConnection, type Resolver } from './address';
export { createNodeHttp, type NodeHttpOptions } from './http-port';
export { createNodeWorkerFactory, type NodeWorkerMode } from './worker-factory';
