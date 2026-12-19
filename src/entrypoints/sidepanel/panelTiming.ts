// Wall time observed in the extension document. Chrome can report the same
// callback as a long task and as part of an interaction. Count their union.
export class BusyWindow {
  private spans: [number, number][] = [];
  constructor(private since: number, public samplePaint = false) {}
  private paints: [number, number][] = [];
  lastPaintMs = 0;

  private frame: number | undefined;
  private pending = false;
  private animation = false;
  private frameStart = 0;
  private channel?: MessageChannel;

  // Sample a frame only after a render or during a panel transition.
  // A message posted from rAF runs after the rendering step. Bound it to
  // one frame so a stalled queue cannot be mistaken for sustained CPU work.
  paint() {
    if (!this.samplePaint || this.frame !== undefined || this.pending) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.pending = true;
      if (!this.channel) {
        this.channel = new MessageChannel();
        this.channel.port1.onmessage = () => {
          this.pending = false;
          this.addPaint(this.frameStart, performance.now());
          if (this.animation) this.paint();
        };
      }
      this.frameStart = performance.now();
      this.channel.port2.postMessage(null);
    });
  }

  transition(finished: Promise<unknown>) {
    this.animation = true;
    const end = () => { this.animation = false; };
    void finished.then(end, end);
    this.paint();
  }

  stop() {
    this.samplePaint = false;
    this.animation = false;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.channel?.port1.close();
    this.channel?.port2.close();
  }

  add(start: number, end: number) {
    if (end > this.since && end > start) this.spans.push([Math.max(this.since, start), end]);
  }

  addPaint(start: number, end: number) {
    this.paints.push([Math.max(this.since, start), Math.min(end, start + 16)]);
  }

  read(now: number) {
    const busy = this.union(this.spans, now);
    this.lastPaintMs = this.paints.length ? this.union(this.spans.concat(this.paints), now) - busy : 0;
    this.spans = [];
    this.paints = [];
    this.since = now;
    return busy;
  }

  private union(spans: [number, number][], now: number) {
    let busy = 0;
    let through = this.since;
    for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
      busy += Math.max(0, Math.min(now, end) - Math.max(through, start));
      through = Math.max(through, end);
    }
    return busy;
  }
}

let active: BusyWindow | undefined;

// React schedules most updates through MessageChannel, outside our timers.
// Stop at the first microtask checkpoint so a yield to the browser or a
// suspended render never gets counted as time spent rendering.
export function markPanelRender() {
  const spans = active;
  if (!spans) return;
  const start = performance.now();
  queueMicrotask(() => spans.add(start, performance.now()));
  spans.paint();
}

export function trackTransition(finished: Promise<unknown>) {
  active?.transition(finished);
}

/** Measure only the synchronous part. Awaiting a fetch or timer isn't busy time. */
export function timePanel<T>(fn: () => T): T {
  const spans = active;
  if (!spans) return fn();
  const start = performance.now();
  try {
    return fn();
  } finally {
    spans.add(start, performance.now());
  }
}

// A timer can queue a promise continuation before returning. Mark the end
// just behind the already queued microtasks, before the next task (including
// network responses). Never wait for the returned promise to settle.
function timeCallback<T>(fn: () => T): T {
  const spans = active;
  if (!spans) return fn();
  const start = performance.now();
  try {
    return fn();
  } finally {
    queueMicrotask(() => spans.add(start, performance.now()));
  }
}

// Install once in the sidebar document only. Timers may be registered before
// a meter is pinned. Keep native IDs, cancellation, arguments and receiver.
export function installPanelTimers(panel: Window = window) {
  const { setTimeout, setInterval, requestAnimationFrame } = panel;
  function wrap(handler: TimerHandler): TimerHandler {
    if (typeof handler !== 'function') return handler;
    return function (this: unknown, ...args: unknown[]) {
      return active ? timeCallback(() => handler.apply(this, args)) : handler.apply(this, args);
    };
  }
  panel.setTimeout = (handler, delay, ...args) => setTimeout(wrap(handler), delay, ...args);
  panel.setInterval = (handler, delay, ...args) => setInterval(wrap(handler), delay, ...args);
  panel.requestAnimationFrame = callback => requestAnimationFrame(t => timeCallback(() => callback(t)));
}

export function observePanel(samplePaint = false) {
  const spans = new BusyWindow(performance.now(), samplePaint);
  active = spans;
  function collect(entries: PerformanceEntry[]) {
    for (const entry of entries) {
      if (entry.entryType === 'event') {
        // Exclude input queuing and waiting for paint.
        const event = entry as PerformanceEventTiming;
        spans.add(event.processingStart, event.processingEnd);
      } else {
        spans.add(entry.startTime, entry.startTime + entry.duration);
      }
    }
  }
  const observer = typeof PerformanceObserver === 'undefined' ? undefined :
    new PerformanceObserver(list => collect(list.getEntries()));
  if (observer) {
    const types = PerformanceObserver.supportedEntryTypes;
    if (types.includes('longtask')) observer.observe({ type: 'longtask' });
    const interactions = { type: 'event', durationThreshold: 16 };
    if (types.includes('event')) observer.observe(interactions);
  }
  return {
    read(now: number) {
      if (observer) collect(observer.takeRecords());
      return spans.read(now);
    },
    get paintMs() { return spans.lastPaintMs; },
    set samplePaint(enabled: boolean) { spans.samplePaint = enabled; },
    stop() {
      spans.stop();
      observer?.disconnect();
      active = undefined;
    },
  };
}
