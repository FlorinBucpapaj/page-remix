/**
 * Saved Ask AI chats (IndexedDB, on this device only).
 *
 * The most recent chats are kept (20 by default, changeable in Settings). Each chat remembers the site it started
 * on and the last mod the AI proposed in it, so "Recent chats" can group them
 * by site, then mod, then add-on.
 */
import { browser } from 'wxt/browser';
import type { ChatMod } from '@/core/chatGroups';
import { db } from './db';
import { getPrefs } from './storage';

export type { ChatMod };
export { groupChats } from '@/core/chatGroups';

/** How many chats are kept (Settings → Ask AI). */
async function keepChats(): Promise<number> {
  return (await getPrefs()).keepChats;
}

export type ToolPart = {
  type: 'tool';
  id: string;
  name: string;
  label: string;
  status: 'running' | 'waiting' | 'ok' | 'error' | 'denied';
  note?: string;
  thumb?: string;
};
export type PlanStep = { text: string; status: 'pending' | 'active' | 'done' };
/** the agent's checklist (update_plan); one per reply, updated in place */
export type PlanPart = { type: 'plan'; steps: PlanStep[] };
export type Part = { type: 'text'; text: string } | ToolPart | PlanPart;
export interface ChatMsg {
  role: 'user' | 'assistant' | 'error';
  text: string;
  ts: number;
  /** attached images (data: URLs), user messages only */
  images?: string[];
  /** text and browser steps in order, assistant messages only */
  parts?: Part[];
  /** how long the agent worked on this reply (ms), assistant messages only */
  ms?: number;
}

export interface SavedChat {
  id: string;
  /** the site the chat started on */
  origin: string;
  title: string;
  /** agent id ('claude' or 'codex'): which subscription answered */
  agent: string | null;
  sessionId: string | null;
  messages: ChatMsg[];
  mod?: ChatMod;
  createdAt: number;
  updatedAt: number;
}

export function chatTitle(messages: ChatMsg[]): string {
  const first = messages.find((m) => m.role === 'user')?.text.replace(/\s+/g, ' ').trim() ?? '';
  return first.length > 80 ? `${first.slice(0, 79)}…` : first || 'New chat';
}

/** Most recent first. */
export async function listChats(): Promise<SavedChat[]> {
  const all = await (await db()).getAllFromIndex('chats', 'byUpdated');
  return all.reverse().slice(0, await keepChats());
}

export async function getChat(id: string): Promise<SavedChat | undefined> {
  return (await db()).get('chats', id);
}

/** Saves a chat and drops the oldest ones beyond the number kept. */
export async function saveChat(chat: SavedChat) {
  const max = await keepChats();
  const d = await db();
  const tx = d.transaction('chats', 'readwrite');
  await tx.store.put(chat);
  let n = 0;
  for await (const cursor of tx.store.index('byUpdated').iterate(null, 'prev')) {
    if (++n > max) await cursor.delete();
  }
  await tx.done;
  await chatsChanged();
}

/** Sets a chat's title in one transaction, so it can't undo a reply saved meanwhile. */
export async function setChatTitle(id: string, title: string) {
  const d = await db();
  const tx = d.transaction('chats', 'readwrite');
  const cur = await tx.store.get(id);
  if (cur) await tx.store.put({ ...cur, title });
  await tx.done;
  if (cur) await chatsChanged();
}

/** Drops the oldest chats beyond the number kept (after the setting is lowered). */
export async function trimChats() {
  const max = await keepChats();
  const d = await db();
  const tx = d.transaction('chats', 'readwrite');
  let n = 0;
  let removed = false;
  for await (const cursor of tx.store.index('byUpdated').iterate(null, 'prev')) {
    if (++n > max) {
      await cursor.delete();
      removed = true;
    }
  }
  await tx.done;
  if (removed) await chatsChanged();
}

export async function clearChats() {
  await (await db()).clear('chats');
  await chatsChanged();
}

export async function deleteChat(id: string) {
  await (await db()).delete('chats', id);
  await chatsChanged();
}

/** The sites that have saved chats (kept in storage.local so the background can check cheaply). */
export async function chatSites(): Promise<string[]> {
  return ((await browser.storage.local.get('chatSites')).chatSites as string[] | undefined) ?? [];
}

async function chatsChanged() {
  const sites = [...new Set((await listChats()).map((c) => c.origin))];
  await browser.storage.local.set({ chatSites: sites });
  notifyChatsChanged();
}

/** Moves chats saved by older versions (one per site in storage.local) into IndexedDB. */
export async function migrateLegacyChats() {
  const all = await browser.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith('chat:'));
  if (!keys.length) return chatsChanged(); // also fills chatSites for chats saved before it existed
  for (const k of keys) {
    const old = all[k] as { agent?: string | null; sessionId?: string | null; messages?: ChatMsg[] } | undefined;
    const messages = old?.messages ?? [];
    if (messages.length) {
      const ts = messages.map((m) => m.ts).filter(Boolean);
      await saveChat({
        id: crypto.randomUUID(),
        origin: k.slice('chat:'.length),
        title: chatTitle(messages),
        agent: old?.agent ?? null,
        sessionId: old?.sessionId ?? null,
        messages,
        createdAt: Math.min(...ts, Date.now()),
        updatedAt: Math.max(...ts, 0) || Date.now(),
      });
    }
  }
  await browser.storage.local.remove(keys);
}

// ---------------------------------------------------------------- change notifications

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sitemods-chats') : null;
function notifyChatsChanged() {
  channel?.postMessage(1);
}
/** Fires when another panel (or this one) saves or deletes a chat. */
export function onChatsChanged(cb: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const bc = new BroadcastChannel('sitemods-chats');
  bc.onmessage = cb;
  return () => bc.close();
}
