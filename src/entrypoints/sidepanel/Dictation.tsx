/**
 * Voice input for the Ask AI box: a mic button in the composer bar. While you
 * talk, a row above the text box shows [stop] [live waveform] [send]. The words
 * appear in the box as you speak and are cleaned up when you stop; send also
 * sends the message. Ctrl+Shift+D: hold to talk, or tap to start and stop. Esc
 * discards.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { dictationDraft, dictationText, removeFillers } from '@/core/voiceText';
import { LEVEL_HISTORY, openMicSetup, startVoice, type VoiceControl } from '@/lib/voice/client';
import { errorText, silentMicText, type VoiceError, type VoicePhase } from '@/lib/voice/protocol';
import { drawWave } from '@/lib/voice/wave';
import { IconArrowUp, IconMic, IconStop, IconX } from './icons';

const HOLD_MS = 400;

interface Live {
  ctl: VoiceControl;
  draft: ReturnType<typeof dictationDraft>;
  finalized: boolean;
  pressAt: number;
  /** the send arrow was clicked: send the message once the text is in */
  sendAfter: boolean;
  hadText: boolean;
}

export function useDictation({
  input,
  setInput,
  area,
  chatId,
  onSend,
}: {
  chatId: string | null;
  input: string;
  setInput: (s: string) => void;
  area: RefObject<HTMLTextAreaElement | null>;
  /** sends the message (what Enter does in the box) */
  onSend: () => void;
}) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [error, setError] = useState<VoiceError | null>(null);
  const [notice, setNotice] = useState('');
  /** the microphone sends only silence (cleared when sound comes, or the recording ends) */
  const [warning, setWarning] = useState('');
  const live = useRef<Live | null>(null);
  const levels = useRef<number[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef(input);
  inputRef.current = input;
  const draw = useRef(0);
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  /** set when a recording sent with the arrow has ended: the message goes once the box shows its text */
  const [sendQueued, setSendQueued] = useState(false);
  useEffect(() => {
    if (!sendQueued) return;
    setSendQueued(false);
    onSendRef.current();
  }, [sendQueued]);

  const write = useCallback(
    (l: Live, text: string) => {
      const cur = inputRef.current;
      const next = l.draft(cur, text, area.current?.selectionStart ?? cur.length);
      if (!next || next.value === cur) return;
      const { value, caret } = next;
      inputRef.current = value;
      setInput(value);
      requestAnimationFrame(() => {
        if (area.current?.value === value) area.current.setSelectionRange(caret, caret);
      });
    },
    [setInput, area],
  );

  const start = useCallback(
    (pressAt = 0) => {
      if (live.current) return;
      setError(null);
      setNotice('');
      setWarning('');
      levels.current = [];
      const t = area.current;
      const v = inputRef.current;
      const s = t?.selectionStart ?? v.length;
      const e = t?.selectionEnd ?? v.length;
      const l: Live = { ctl: { stop() {}, cancel() {} }, draft: dictationDraft(v, s, e), finalized: false, pressAt, sendAfter: false, hadText: false };
      live.current = l;
      setPhase('starting');
      l.ctl = startVoice({
        phase(p, err) {
          if (live.current !== l) return;
          setPhase(p === 'error' ? 'idle' : p);
          if (p === 'idle' || p === 'error') {
            if (!l.finalized) write(l, '');
            live.current = null;
            setWarning('');
            if (p === 'idle' && l.sendAfter && l.hadText) setSendQueued(true);
          }
          if (p === 'error') setError(err ?? { code: 'failed', message: '' });
        },
        level(v) {
          if (live.current !== l) return;
          levels.current.push(v);
          if (levels.current.length > LEVEL_HISTORY) levels.current.splice(0, levels.current.length - LEVEL_HISTORY);
          if (!draw.current)
            draw.current = requestAnimationFrame(() => {
              draw.current = 0;
              if (canvas.current) drawWave(canvas.current, levels.current, matchMedia('(prefers-reduced-motion: reduce)').matches);
            });
        },
        mic(silent, device) {
          if (live.current === l) setWarning(silent ? silentMicText(device) : '');
        },
        preview(committed, tentative) {
          if (live.current === l) write(l, dictationText(committed, tentative));
        },
        final(text, heard) {
          if (live.current !== l) return;
          const clean = removeFillers(text);
          l.finalized = true;
          l.hadText = !!clean;
          write(l, clean);
          if (!clean) {
            setNotice(heard ? 'Nothing to add' : 'No speech heard');
            setTimeout(() => setNotice(''), 1800);
          }
          area.current?.focus();
        },
      });
    },
    [area, write],
  );

  const stop = useCallback(() => live.current?.ctl.stop(), []);
  const [, rerender] = useState(0);
  const stopAndSend = useCallback(() => {
    const l = live.current;
    if (!l || l.sendAfter) return;
    l.sendAfter = true;
    rerender((n) => n + 1);
    l.ctl.stop();
  }, []);
  const discard = useCallback(() => {
    const l = live.current;
    if (!l) return;
    live.current = null;
    l.ctl.cancel();
    setPhase('idle');
    setWarning('');
    if (!l.finalized) write(l, '');
  }, [write]);

  // Keep the composer mounted (and focused) when a new chat receives its id.
  useEffect(() => {
    discard();
    setNotice('');
    setError(null);
  }, [chatId, discard]);

  // stop when the panel closes
  useEffect(() => () => {
    const l = live.current;
    live.current = null;
    l?.ctl.cancel();
    cancelAnimationFrame(draw.current);
  }, []);

  // the waveform starts flat
  useEffect(() => {
    if (phase !== 'idle' && canvas.current) drawWave(canvas.current, levels.current);
  }, [phase]);

  /** Ctrl+Shift+D and Esc, from the text box. Returns true when handled. */
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && live.current) {
        e.preventDefault();
        discard();
        return true;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyD') {
        e.preventDefault();
        if (e.repeat) return true;
        if (live.current) stop();
        else start(performance.now());
        return true;
      }
      return false;
    },
    [discard, start, stop],
  );
  // Key release may go to another control, or another window entirely.
  useEffect(() => {
    const release = (e: KeyboardEvent) => {
      const l = live.current;
      if (!l?.pressAt || !e.isTrusted) return;
      if (e.code !== 'KeyD' && !['Shift', 'Control', 'Meta'].includes(e.key)) return;
      const held = performance.now() - l.pressAt;
      l.pressAt = 0;
      if (held >= HOLD_MS) stop();
    };
    const blur = () => { if (live.current?.pressAt) stop(); };
    window.addEventListener('keyup', release, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keyup', release, true);
      window.removeEventListener('blur', blur);
    };
  }, [stop]);

  const active = phase !== 'idle';
  /** while recording: a full-width row above the text box */
  const bar = active ? (
    <div className="dictation-bar" role="group" aria-label="Voice input">
      {phase === 'transcribing' ? (
        <span className="dictation-spin" role="status" aria-label="Transcribing" />
      ) : (
        <button type="button" className="dictation-stop" aria-label="Stop voice input" title="Stop: put the text in the box (Esc discards)" onClick={stop}>
          <IconStop size={12} />
        </button>
      )}
      <canvas ref={canvas} className="dictation-wave" aria-hidden="true" />
      <button
        type="button"
        className="dictation-send"
        aria-label="Stop and send"
        title="Stop and send the message"
        disabled={live.current?.sendAfter}
        onClick={stopAndSend}
      >
        <IconArrowUp size={15} />
      </button>
    </div>
  ) : null;
  const control = active ? null : (
    <button
      type="button"
      className="icon-btn"
      aria-label="Start voice input"
      title="Voice input (Ctrl+Shift+D): click, or hold the keys to talk"
      onClick={() => {
        area.current?.focus();
        start();
      }}
    >
      <IconMic />
    </button>
  );

  const status =
    error || notice || warning ? (
      <div className={`dictation-status${error || warning ? ' error' : ''}`} role={error || warning ? 'alert' : 'status'}>
        <span title={error?.message}>{error ? errorText(error) : warning || notice}</span>
        {error?.code === 'mic-permission' && (
          <button type="button" className="mini-btn" onClick={() => (openMicSetup(), setError(null))}>
            Allow microphone
          </button>
        )}
        {error && !['companion', 'companion-old', 'model', 'no-mic', 'mic-permission'].includes(error.code) && (
          <button type="button" className="mini-btn" onClick={() => start()}>
            Retry
          </button>
        )}
        {error && (
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setError(null)}>
            <IconX size={12} />
          </button>
        )}
      </div>
    ) : null;

  return { control, bar, status, active, onKeyDown };
}
