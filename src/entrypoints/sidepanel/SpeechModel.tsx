/** "The speech model isn't here yet": says what it is, and gets it. Used by Settings and Live fact-check. */
import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { SPEECH_DOWNLOAD_KEY, type SpeechDownload } from '@/lib/speechDownload';

const mb = (bytes: number) => Math.round(bytes / 1e6);

function useDownload(): SpeechDownload | null {
  const [d, set] = useState<SpeechDownload | null>(null);
  useEffect(() => {
    void browser.storage.session.get(SPEECH_DOWNLOAD_KEY).then((r) => set((r[SPEECH_DOWNLOAD_KEY] as SpeechDownload) ?? null));
    const on = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && SPEECH_DOWNLOAD_KEY in changes) set((changes[SPEECH_DOWNLOAD_KEY].newValue as SpeechDownload) ?? null);
    };
    browser.storage.onChanged.addListener(on);
    return () => browser.storage.onChanged.removeListener(on);
  }, []);
  return d;
}

/** `size`: bytes to download, or undefined when the companion is too old to do it. `onDone`: ask the companion again. */
export function SpeechModel({ size, onDone }: { size?: number; onDone: () => void }) {
  const d = useDownload();
  const done = useRef(onDone);
  done.current = onDone;
  const running = d?.state === 'downloading';
  const was = useRef(false);
  useEffect(() => {
    if (was.current && d?.state === 'done') done.current();
    was.current = running;
  }, [d, running]);

  if (!size) return <p className="warn small">Update the companion app to download the speech model.</p>;
  const total = (running && d.total) || size;
  const received = running ? d.received : 0;
  return (
    <div className="speech-model">
      <p className="small">
        {running
          ? `Downloading the speech model: ${mb(received)} of ${mb(total)} MB. You can close this panel.`
          : `Turning speech into text needs a speech model on this computer: one download of ${mb(size)} MB.`}
      </p>
      {running && <progress max={total} value={received} aria-label="Speech model download" />}
      {d?.state === 'error' && <p className="warn small" role="alert">{d.message}</p>}
      <p className="small muted">
        <button className="mini-btn" onClick={() => void browser.runtime.sendMessage({ type: running ? 'speech:cancel' : 'speech:download' })}>
          {running ? 'Stop' : d?.state === 'error' ? 'Try again' : 'Download'}
        </button>{' '}
        {!running && (
          <>
            From Hugging Face.{' '}
            <a href="https://huggingface.co/nvidia/parakeet-unified-en-0.6b" target="_blank" rel="noreferrer">
              Parakeet by NVIDIA
            </a>
            , CC BY 4.0. English only.
          </>
        )}
      </p>
    </div>
  );
}
