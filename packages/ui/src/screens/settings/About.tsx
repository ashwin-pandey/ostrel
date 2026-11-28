import { Logo } from '../../brand/Logo';
import { NOTICE_TEXT } from '@ostrel/shared';
import { Lock, Mail, Scale } from 'lucide-react';
import { ScreenBar } from '../../components/ScreenBar';
import { usePlatform } from '../../platform/Platform';
import { moreRoutes } from '../../routes';

/**
 * About and legal (mock 36): the name, the "no sources included" statement, the repository notice, the licence,
 * the privacy model and, when one is configured, the takedown contact. It never names or links any source.
 */
export function About() {
  const { appVersion, projectContact } = usePlatform();
  return (
    <main className="screen">
      <ScreenBar title="About and legal" back={{ to: moreRoutes.root, label: 'More' }} />
      <div className="about-head">
        <Logo size={56} />
        <h2>Ostrel</h2>
        <div className="about-head__sub">Version {appVersion}</div>
      </div>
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
