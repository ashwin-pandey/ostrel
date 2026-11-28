import type { Source } from './source';

/** A package's default export may be a factory: one function serving every `sources[].key` of the manifest. */
export type SourceFactory = (key: string) => Source;

/** Identity helper that gives a factory its type. The host calls it with the sub-source key. */
export function defineSource(factory: SourceFactory): SourceFactory {
  return factory;
}
