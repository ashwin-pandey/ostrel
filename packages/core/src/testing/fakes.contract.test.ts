import { describe, expect, it } from 'vitest';
import { runDbPortContract, runFilePortContract, runSecretPortContract, type TestApi } from './contracts';
import { createFakeDb } from './fake-db';
import { createFakeFiles } from './fake-files';
import { createFakeSecrets } from './fake-secrets';

// Vitest's describe/it/expect satisfy the small TestApi the suites are written against.
const t = { describe, it, expect } as unknown as TestApi;

runDbPortContract(async () => createFakeDb(), t, { guardsOuterUse: true });
runFilePortContract(async () => createFakeFiles(), t);
runSecretPortContract(async () => createFakeSecrets(), t);
