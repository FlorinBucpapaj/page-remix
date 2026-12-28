/** Voice input's place among the global mods in "This site": built in, so it is always listed and can't be removed. */
import { useState } from 'react';
import { browser } from 'wxt/browser';
import { GLOBAL_PATTERN } from '@/core/scope';
import { setPrefs } from '@/lib/storage';
import { IconMic } from './icons';

/**
 * Adds the mic button to text boxes on every site, including pages already open.
 * Call it straight from a click: the browser only asks for access during one.
 * False when access to all websites was refused.
 */
export async function turnOnVoice(): Promise<boolean> {
  const granted = await browser.permissions.request({ origins: [GLOBAL_PATTERN] }).catch(() => false);
  if (!granted) return false;
  await setPrefs({ voiceEverywhere: true });
  await browser.runtime.sendMessage({ type: 'sync' }).catch(() => {});
  await browser.runtime.sendMessage({ type: 'voice:inject' }).catch(() => {});
  return true;
}

export function VoiceCard({ on, onOpen }: { on: boolean; onOpen: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function toggle() {
    setBusy(true);
    setError('');
    try {
      if (on) await setPrefs({ voiceEverywhere: false });
      else if (!(await turnOnVoice())) setError('Allow access to all websites to add the mic to their text boxes.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="installed-card">
      <button className="mod-open" onClick={onOpen} title={'Voice input\nA mic button in text boxes on every site. Opens its settings.'}>
        <span className="mod-symbol" data-icon="mic"><IconMic size={19} strokeWidth={1.7} /></span>
        <span className="mod-title">Voice input</span>
      </button>
      <div className="mod-actions">
        <button className="mod-switch" role="switch" aria-label="Voice input" aria-checked={on}
          title={`${on ? 'Pause' : 'Enable'} Voice input`} disabled={busy} onClick={() => void toggle()} />
      </div>
      {error && <p className="small warn">{error}</p>}
    </div>
  );
}
