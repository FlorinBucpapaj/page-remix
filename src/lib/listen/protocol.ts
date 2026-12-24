/** Live fact-check: messages between videos (content script), the background and the side panel. */
import type { Look } from '@/kit/theme';
import type { ListenPrefs } from '@/lib/storage';

export type ItemKind = 'claim' | 'question';

/** What the page says about the video, so a check knows who and what is meant. */
export interface VideoAbout {
  title: string;
  channel: string;
  /** e.g. the category of a Twitch stream */
  topic: string;
  site: string;
  published: string;
}

export interface ListenItem {
  id: string;
  kind: ItemKind;
  /** the claim or question, readable on its own */
  text: string;
  /** as it was said */
  said: string;
  /** what was said around it */
  context: string;
  about?: VideoAbout;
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
export type PageSettings = Pick<ListenPrefs, 'show' | 'corner' | 'cardSeconds'> & { auto: boolean; pictures: boolean; look: Look };

/** video → background, on a port named 'listen' (one port per video) */
export type VideoRequest =
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'audio'; pcm: string; flush?: boolean }
  | { type: 'about'; about: VideoAbout }
  /** the video when this item was said: base64 JPEG */
  | { type: 'picture'; id: string; jpeg: string }
  | { type: 'check'; id: string }
  | { type: 'dismiss'; id: string };

/** background → video */
export type VideoEvent =
  | { type: 'ready' }
  /** ago: for a new item, ms since it was heard */
  | { type: 'item'; item: ListenItem; ago?: number }
  /** a check was asked for on an item that is no longer known */
  | { type: 'gone'; id: string }
  | { type: 'problem'; message: string }
  | { type: 'stopped'; message: string };

export const LISTEN_PORT = 'listen';
export const tabKey = (tabId: number) => `listen:${tabId}`;

const POINTING = new RegExp(
  [
    "look(ing)? at (this|that|these|those|the)", "(as )?(you|we) can (all )?see", "as (shown|seen)", "see (this|that|these|those|here)",
    "(this|that|these|those) (right |over )?(one|ones|here|there|guy|chart|graph|table|map|picture|image|photo|clip|screenshot|screen|slide|number|numbers|line|bar|figure|diagram|headline|tweet|post|article|logo)",
    "(right|over|up|down) (here|there)", "on (the|my|your) (screen|left|right|top|bottom)", "(what|who)('s| is| are| was) (this|that|these|those|it)",
  ].map((p) => `\\b${p}\\b`).join('|'),
  'i',
);
/** Do these words mean something on the screen? Looks at the sentence and what was said just before it. */
export function pointsAtScreen(i: Pick<ListenItem, 'text' | 'said' | 'context'>): boolean {
  const at = i.context.indexOf(i.said);
  return POINTING.test(`${at > 0 ? i.context.slice(Math.max(0, at - 120), at) : ''} ${i.said} ${i.text}`);
}

export const VERDICT_LABEL: Record<string, string> = {
  true: 'True',
  'mostly true': 'Mostly true',
  misleading: 'Misleading',
  false: 'False',
  unclear: 'Unclear',
};

export const NOT_ENGLISH = "This doesn't sound like English, which is the only language the speech model knows.";
