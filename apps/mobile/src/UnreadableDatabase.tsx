import { Loader } from '@ostrel/ui';
import { useState } from 'react';

type Step = 'ask' | 'confirm' | 'working' | 'failed';

/**
 * Shown instead of the generic start-up error when the library file is encrypted with a key that is not on this phone (for
 * example after a restore onto a new phone). Nothing is touched until the person confirms Start fresh.
 */
export function UnreadableDatabase({ onStartFresh, onQuit }: { onStartFresh: () => Promise<void>; onQuit?: () => void }) {
  const [step, setStep] = useState<Step>('ask');

  const confirm = () => {
    setStep('working');
    onStartFresh().catch(() => setStep('failed'));
  };

  if (step === 'working') {
    return (
      <main className="error-screen" aria-busy="true">
        <Loader label="Starting fresh" />
        <p>Starting fresh…</p>
      </main>
    );
  }
  if (step === 'confirm' || step === 'failed') {
    return (
      <main className="error-screen">
        <h1>Start with an empty library?</h1>
        <p>This permanently deletes the library saved on this phone: your series, chapters, reading progress, history and categories. It cannot be undone.</p>
        {step === 'failed' ? <p role="alert">Ostrel could not start fresh. Try again.</p> : null}
        <div className="btns">
          <button type="button" className="btn" onClick={() => setStep('ask')}>
            Cancel
          </button>
          <button type="button" className="btn btn--danger" onClick={confirm}>
            Delete and start fresh
          </button>
        </div>
        {onQuit ? (
          <button type="button" className="btn" onClick={onQuit}>
            Quit
          </button>
        ) : null}
      </main>
    );
  }
  return (
    <main className="error-screen">
      <h1>Your library is protected with a key that is not on this phone</h1>
      <p>The key stays on the phone the library was made on. This can happen after restoring a backup onto a new phone. Your library file has not been changed or deleted.</p>
      <p className="help">If you have the original phone, open Ostrel there instead. To use Ostrel here you can start with an empty library.</p>
      <div className="btns">
        {onQuit ? (
          <button type="button" className="btn" onClick={onQuit}>
            Quit
          </button>
        ) : null}
        <button type="button" className="btn btn--danger" onClick={() => setStep('confirm')}>
          Start fresh
        </button>
      </div>
    </main>
  );
}
