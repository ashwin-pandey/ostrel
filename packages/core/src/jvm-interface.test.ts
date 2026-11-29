import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { CORE_API_SURFACE, createStubCore, type InstallPlan, type SourceInfo, type UpdatePlan } from './core-api';
import type { JvmCall, JvmNetHandler, JvmPort, JvmStatus, Ports } from './ports';
import { createFakePorts } from './testing/fakes';

describe('J1 interface: JvmPort and the core API additions (ITT-98)', () => {
  it('Ports.jvm is optional, so every existing adapter and fake still satisfies Ports', () => {
    const fake = createFakePorts();
    const asPorts: Ports = fake; // compiles without a jvm member
    expect(asPorts.jvm).toBeUndefined();
  });

  it('JvmPort has the operations of J1.1 plus inspectApk', () => {
    const status: JvmStatus = { state: 'stopped' };
    const call: JvmCall = { pkg: 'com.example.ext', method: 'getPopular', args: [1], budgetMs: 45_000 };
    const handler: JvmNetHandler = async () => ({ status: 200, headers: {}, bodyPath: 'tmp/x' });
    const port: JvmPort = {
      status: async () => status,
      start: async () => undefined,
      stop: async () => undefined,
      inspectApk: async () => ({ pkg: call.pkg, versionCode: 1, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] }),
      installApk: async () => ({ pkg: call.pkg, versionCode: 1, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] }),
      uninstallApk: async () => undefined,
      fetchImage: async () => ({ path: 'jvm-io/x', mime: 'image/png' }),
      call: async () => null,
      setNetworkHandler: () => undefined,
      onWebViewEvent: () => () => undefined,
    };
    expect(Object.keys(port).sort()).toEqual(['call', 'fetchImage', 'inspectApk', 'installApk', 'onWebViewEvent', 'setNetworkHandler', 'start', 'status', 'stop', 'uninstallApk']);
    expect(typeof handler).toBe('function');
  });

  it('SourceService gains jvmStatus and the preference methods; RepoService.add takes an APK variant', () => {
    expect(CORE_API_SURFACE.sources).toEqual(expect.arrayContaining(['jvmStatus', 'preferences', 'setPreference']));
    const core = createStubCore();
    expect(() => core.sources.jvmStatus()).toThrow('core.sources.jvmStatus');
    expect(() => core.sources.preferences(1)).toThrow('core.sources.preferences');
    expect(() => core.sources.setPreference(1, 'k', true)).toThrow('core.sources.setPreference');
  });

  it('the APK-only fields are optional on SourceInfo, InstallPlan and UpdatePlan', () => {
    const info: SourceInfo = { id: 1, pkgRowId: 1, key: 'en', name: 'S', lang: 'en', homeUrl: null, message: null, pinned: false, contentType: 'manga', contentWarning: 'safe', enabled: true };
    const jvmInfo: SourceInfo = { ...info, backend: 'jvm' };
    const plan = { repoId: 1, pkgId: 'p', name: 'n', version: 1, contentType: 'manga', contentWarning: 'safe', domains: [], permissions: [], sha256: 'a'.repeat(64), sources: [], signingKey: 'k', extraHost: null } satisfies InstallPlan;
    const apkPlan: InstallPlan = { ...plan, backend: 'jvm', signerSha256: 'b'.repeat(64), apkSha256: 'c'.repeat(64), libVersion: 15, androidPermissions: ['android.permission.INTERNET'], trustTier: 'unsandboxed' };
    const update: UpdatePlan = { pkgRowId: 1, repoId: 1, pkgId: 'p', fromVersion: 1, toVersion: 2, name: 'n', addedDomains: [], addedPermissions: [], contentWarning: null, keyChanged: false, requiresReapproval: false, sha256: 'a'.repeat(64), backend: 'jvm', signerSha256: 'b'.repeat(64), signerChanged: false };
    expect([info.backend, jvmInfo.backend, apkPlan.trustTier, update.signerChanged]).toEqual([undefined, 'jvm', 'unsandboxed', false]);
  });

  it('RepoService accepts the apk variant in its types, and listed catalog repositories carry no kind', async () => {
    const core = await createCore(createFakePorts());
    const add: typeof core.repos.add = core.repos.add;
    expect(typeof add).toBe('function');
    expect((await core.repos.list()).every((r) => r.kind === undefined)).toBe(true);
  });
});
