/** Messages between voice input clients (text boxes on pages, Ask AI) and the background. */

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing' | 'error';

export type VoiceErrorCode =
  /** the companion app isn't installed or couldn't start */
  | 'companion'
  /** the companion is too old for voice input */
  | 'companion-old'
  /** the speech engine couldn't run */
  | 'engine'
  /** the speech model files are missing */
  | 'model'
  /** the microphone isn't allowed for the extension yet */
  | 'mic-permission'
  | 'no-mic'
  | 'mic-failed'
  | 'failed';

export interface VoiceError {
  code: VoiceErrorCode;
  message: string;
}

/** client → background, on a port named 'voice' */
export type VoiceRequest = { type: 'start' } | { type: 'stop' } | { type: 'cancel' } | { type: 'setup' };

/** background → client */
export type VoiceEvent =
  | { type: 'phase'; phase: VoicePhase; error?: VoiceError }
  | { type: 'level'; v: number }
  /** the microphone sent only silence for a while (or, silent false, sound again) */
  | { type: 'mic'; silent: boolean; device: string }
  | { type: 'preview'; committed: string; tentative: string }
  | { type: 'final'; text: string; heard: boolean };

export const VOICE_PORT = 'voice';
export const VOICE_OFFSCREEN_PORT = 'voice-offscreen';

export function silentMicText(device: string): string {
  return `No sound from ${device}. Check the microphone, or the browser's microphone setting.`;
}

export function errorText(e: VoiceError): string {
  switch (e.code) {
    case 'companion':
      return 'Voice input needs the Page Remix companion app. Set it up from Ask AI.';
    case 'companion-old':
      return 'Update the Page Remix companion app to use voice input.';
    case 'model':
      return 'The speech model isn’t downloaded yet. Get it in Page Remix: Settings → Voice input.';
    case 'mic-permission':
      return 'Allow the microphone for Page Remix first.';
    case 'no-mic':
      return 'No microphone found.';
    default:
      return e.message || 'Voice input failed.';
  }
}
