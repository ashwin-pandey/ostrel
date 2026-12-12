import { useEffect, useState } from 'react';
import { Logo } from '../../brand/Logo';
import { NOTICE_TEXT } from '@ostrel/shared';
import { Lock, Mail, Scale } from 'lucide-react';
import { ScreenBar } from '../../components/ScreenBar';
import { scrubLog } from '../../lib/scrub-log';
import { buildTimeLabel, commitLabel, formatBuildInfo, usePlatform, type DeviceInfo, type RuntimeInfo } from '../../platform/Platform';
import { moreRoutes } from '../../routes';

/**
 * About and legal (mock 36): the name, the "no sources included" statement, the repository notice, the licence,
 * the privacy model and, when one is configured, the takedown contact. It never names or links any source.
 */
export function About() {
  const { appVersion, buildInfo, deviceInfo, runtimeInfo, diagnosticsLog, projectContact } = usePlatform();
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [logState, setLogState] = useState<'idle' | 'copied' | 'failed' | 'empty' | 'unreadable'>('idle');
  // Reading the phone must never break the screen: a failure just leaves those rows out.
  useEffect(() => {
    let live = true;
    deviceInfo().then((d) => live && setDevice(d), () => undefined);
    runtimeInfo().then((r) => live && setRuntime(r), () => undefined);
    return () => {
      live = false;
    };
  }, [deviceInfo, runtimeInfo]);
  const row = (label: string, value: string) => (
    <li className="kv" data-row={label} key={label}>
      <span>{label}</span>
      <span>{value}</span>
    </li>
  );
  const copyLog = () => {
    if (!diagnosticsLog) return;
    diagnosticsLog().then(
      (raw) => {
        if (raw === null) return setLogState('unreadable');
        const text = scrubLog(raw);
        if (text === '') return setLogState('empty');
        navigator.clipboard.writeText(text).then(
          () => setLogState('copied'),
          () => setLogState('failed'),
        );
      },
      () => setLogState('unreadable'),
    );
  };
  const copy = () => {
    const text = formatBuildInfo({ buildInfo, device, runtime });
    navigator.clipboard.writeText(text).then(
      () => setCopyState('copied'),
      () => setCopyState('failed'),
    );
  };
  return (
    <main className="screen">
      <ScreenBar title="About and legal" back={{ to: moreRoutes.root, label: 'More' }} />
      <div className="about-head">
        <Logo size={56} />
        <h2>Ostrel</h2>
        <div className="about-head__sub">Version {appVersion}</div>
      </div>
      <ul className="list" aria-label="Build information">
        {row('Version', buildInfo.version)}
        {row('Build', buildInfo.build)}
        {row('Commit', commitLabel(buildInfo))}
        {row('Built', buildTimeLabel(buildInfo))}
        {row('Build type', buildInfo.buildType)}
        {device ? row(/^Android/.test(device.osVersion) ? 'Android version' : 'iOS version', device.osVersion) : null}
        {device ? row('Device', device.model) : null}
      </ul>
      {runtime ? (
        <ul className="list" aria-label="Android extension runtime">
          {row('Embedded', runtime.embedded ? 'Yes' : 'No')}
          {runtime.embedded && runtime.heapLimitMb !== undefined ? row('Heap limit', `${Math.round(runtime.heapLimitMb)} MB`) : null}
          {runtime.embedded && runtime.serverVersion ? row('Server version', runtime.serverVersion) : null}
          {row('State', runtime.state)}
        </ul>
      ) : null}
      <div className="toolbar" style={{ justifyContent: 'center' }}>
        <button type="button" className="btn" onClick={copy}>
          Copy build info
        </button>
      </div>
      {diagnosticsLog ? (
        <div className="toolbar" style={{ justifyContent: 'center' }}>
          <button type="button" className="btn" onClick={copyLog}>
            Copy diagnostics log
          </button>
        </div>
      ) : null}
      {logState === 'copied' ? <p role="status" className="help" style={{ textAlign: 'center' }}>Copied</p> : null}
      {logState === 'failed' ? <p role="status" className="help" style={{ textAlign: 'center' }}>Could not copy the log.</p> : null}
      {logState === 'empty' ? <p role="status" className="help" style={{ textAlign: 'center' }}>Nothing has been logged yet.</p> : null}
      {logState === 'unreadable' ? <p role="status" className="help" style={{ textAlign: 'center' }}>The log could not be read.</p> : null}
      {copyState === 'copied' ? <p role="status" className="help" style={{ textAlign: 'center' }}>Copied</p> : null}
      {copyState === 'failed' ? <p role="status" className="help" style={{ textAlign: 'center' }}>Could not copy. Select and copy the rows above instead.</p> : null}
      <div className="card">
        <h2>No sources included</h2>
        <p>This app has no affiliation with any content provider and hosts no content. You add sources yourself and are responsible for how you use them.</p>
      </div>
      <div className="card">
        <h2>Notice about repositories</h2>
        <p>{NOTICE_TEXT}</p>
      </div>
      <ul className="list">
        {projectContact ? (
          <li className="row">
            <Mail size={22} strokeWidth={1.5} aria-hidden="true" />
            <span className="grow">
              <span className="t">Contact and takedown</span>
              <span className="s">{projectContact}</span>
            </span>
          </li>
        ) : null}
        <li className="row">
          <Scale size={22} strokeWidth={1.5} aria-hidden="true" />
          <span className="grow">
            <span className="t">Open source</span>
            <span className="s">Ostrel is released under the Apache License 2.0.</span>
          </span>
        </li>
        <li className="row">
          <Lock size={22} strokeWidth={1.5} aria-hidden="true" />
          <span className="grow">
            <span className="t">Privacy</span>
            <span className="s">Everything stays on this device. There is no account and nothing is sent to the project.</span>
          </span>
        </li>
      </ul>
    </main>
  );
}
