/** Live fact-check: messages between videos (content script), the background and the side panel. */
import type { ListenPrefs } from '@/lib/storage';

export type ItemKind = 'claim' | 'question';

export interface ListenItem {
  id: string;
  kind: ItemKind;
  /** the claim or question, readable on its own */
  text: string;
  /** as it was said */
  said: string;
  /** what was said around it */
  context: string;
  at: number;
  state: 'new' | 'checking' | 'done' | 'failed' | 'dismissed';
  verdict?: string;
  answer?: string;
  source?: string;
  error?: string;
}

/** What a tab heard, for the side panel (session storage: gone when the browser closes). */
export interface TabListen {
  /** videos being listened to in this tab */
  listening: number;
  /** newest last */
  items: ListenItem[];
  /** the last words heard */
  heard: string;
  /** why nothing is found right now, or '' */
  problem: string;
}

/** Settings the page needs. */
export type PageSettings = Pick<ListenPrefs, 'show' | 'corner' | 'cardSeconds'> & { auto: boolean };

/** video → background, on a port named 'listen' (one port per video) */
export type VideoRequest =
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'audio'; pcm: string; flush?: boolean }
  | { type: 'check'; id: string }
  | { type: 'dismiss'; id: string };

/** background → video */
export type VideoEvent =
  | { type: 'ready' }
  | { type: 'item'; item: ListenItem }
  | { type: 'problem'; message: string }
  | { type: 'stopped'; message: string };

export const LISTEN_PORT = 'listen';
export const tabKey = (tabId: number) => `listen:${tabId}`;

export const VERDICT_LABEL: Record<string, string> = {
  true: 'True',
  'mostly true': 'Mostly true',
  misleading: 'Misleading',
  false: 'False',
  unclear: 'Unclear',
};

export const NOT_ENGLISH = "This doesn't sound like English, which is the only language the speech model knows.";
