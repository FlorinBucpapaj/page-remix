// The processes API is channel-dependent, even when present in the manifest.
// Only retain Page Remix's own measurements. A tab's renderer includes the
// website, video and other extensions and must never be charged to a mod.
interface ProcessRow {
  type: string;
  tasks: { title: string }[];
  cpu?: number;
  privateMemory?: number;
}
type Rows = Record<string, ProcessRow>;
type Listener = (rows: Rows) => void;
interface Feed {
  addListener(fn: Listener): void;
  removeListener(fn: Listener): void;
}
interface ProcessAPI {
  onUpdated?: Feed;
  onUpdatedWithMemory?: Feed;
}
export interface ProcessUsage {
  cpu: number | null;
  memory: number | null;
}

/** Process and heap readings have different scopes. Never add them together. */
export function memoryMeter(privateBytes: number | null | undefined, heap: number | null | undefined, windowsBytes?: number | null) {
  if (privateBytes != null) {
    return { source: 'chrome', label: 'Private RAM', short: 'RAM', bytes: privateBytes, hint: 'Chrome Task Manager · Page Remix process' };
  }
  if (windowsBytes != null) {
    return { source: 'windows', label: 'Private RAM', short: 'RAM', bytes: windowsBytes, hint: 'Windows companion · Page Remix process private bytes' };
  }
  return { source: 'heap', label: 'JS heap', short: 'JS heap', bytes: heap, hint: 'JavaScript heap reported by the browser' };
}

/** Process readings of the browser and of the companion can be added: same unit, different processes. */
export const plus = <T extends number | null | undefined>(base: T, more: number | null | undefined) => (base == null ? base : base + (more ?? 0));

function valid(n: number | undefined) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

export function ownProcess(rows: Rows, workerURL: string): ProcessUsage | null {
  // Task prefixes are localized. A display name alone could belong to
  // another extension. Require our exact worker URL and a unique match.
  const matches = Object.values(rows).filter(p => p.type === 'extension' &&
    p.tasks.some(t => t.title.endsWith(workerURL)));
  if (matches.length !== 1) return null;
  const { cpu, privateMemory } = matches[0];
  return { cpu: valid(cpu), memory: valid(privateMemory) };
}

export function processAPI(): ProcessAPI | undefined {
  try {
    return (globalThis as { chrome?: { processes?: ProcessAPI } }).chrome?.processes;
  } catch {
    return undefined;
  }
}

export function watchProcess(
  api: ProcessAPI | undefined,
  workerURL: string,
  memory: boolean,
  publish: (reading: ProcessUsage | null) => void,
) {
  let last: ProcessUsage | null = null;
  let at = 0;
  let stopped = false;
  let feed: Feed | undefined;
  const receive: Listener = rows => {
    if (stopped) return;
    last = ownProcess(rows, workerURL);
    at = performance.now();
    publish(last);
  };
  try {
    feed = memory ? api?.onUpdatedWithMemory ?? api?.onUpdated : api?.onUpdated;
    if (!feed) return null;
    feed.addListener(receive);
  } catch {
    // A permission may have been withdrawn since the API was checked.
    return null;
  }
  return {
    read: () => performance.now() - at <= 3500 ? last : null,
    stop() {
      stopped = true;
      last = null;
      try { feed?.removeListener(receive); } catch { /* already revoked */ }
    },
  };
}
