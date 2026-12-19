/**
 * Recognizes "you've hit your usage limit" errors from the agent CLIs, and
 * when the limit resets, so the chat can say so and offer another agent.
 *
 * Seen in the wild (wording changes between versions, so matching is loose):
 * - Codex: "You've hit your usage limit. Upgrade to Pro (…) or try again in 2 days 3 hours 5 minutes."
 * - Codex: "You've hit your usage limit. … try again at 3:45 PM."
 * - Claude Code: "Claude AI usage limit reached|1750000000" (epoch seconds)
 * - Claude Code: "5-hour limit reached ∙ resets 3pm (Europe/Tirane)", "You've hit your limit · resets 3pm"
 * - HTTP: "429 Too Many Requests", "rate limit exceeded"
 */

export interface UsageLimit {
  /** when the limit resets (ms since epoch), if the message says exactly */
  resetAt: number | null;
  /** the reset time as the message wrote it, when it can't be turned into a date */
  resetText: string | null;
}

const LIMIT_RE =
  /usage limit|rate[- ]limit|limit reached|hit your (?:usage |weekly |daily )?limit|out of (?:credits|usage)|quota (?:exceeded|reached)|too many requests|\b429\b/i;

const UNITS: [RegExp, number][] = [
  [/^(?:d|days?)$/i, 86_400_000],
  [/^(?:h|hrs?|hours?)$/i, 3_600_000],
  [/^(?:m|mins?|minutes?)$/i, 60_000],
  [/^(?:s|secs?|seconds?)$/i, 1000],
];

/** "2 days 3 hours 5 minutes", "3h 20m", "47 minutes" → ms (0 if none). */
export function parseSpan(s: string): number {
  let total = 0;
  for (const m of s.matchAll(/(\d+)\s*([a-z]+)/gi)) {
    const unit = UNITS.find(([re]) => re.test(m[2]));
    if (unit) total += Number(m[1]) * unit[1];
  }
  return total;
}

export function parseUsageLimit(message: string, now = Date.now()): UsageLimit | null {
  if (!message || !LIMIT_RE.test(message)) return null;

  const epoch = /\|(\d{10})(?!\d)/.exec(message);
  if (epoch) return { resetAt: Number(epoch[1]) * 1000, resetText: null };

  const rel = /(?:try again|resets?|available again)\s+in\s+([^.·∙\n]{1,60})/i.exec(message);
  if (rel) {
    const ms = parseSpan(rel[1]);
    if (ms) return { resetAt: now + ms, resetText: null };
  }

  const at = /(?:resets?|try again)\s+(?:at\s+|on\s+)?([^.·∙\n]{1,48})/i.exec(message);
  const text = at?.[1].trim().replace(/[,;:]$/, '');
  if (text && /\d/.test(text) && !/^in\s/i.test(text)) return { resetAt: null, resetText: text };

  return { resetAt: null, resetText: null };
}

/** "at 3:45 PM (in 2h 10m)", "Dec 4, 9:00 AM (in 1d 3h)", "now". */
export function describeReset(limit: UsageLimit, now = Date.now()): string | null {
  if (limit.resetAt) {
    const left = limit.resetAt - now;
    if (left <= 0) return 'now';
    const d = new Date(limit.resetAt);
    const sameDay = d.toDateString() === new Date(now).toDateString();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const when = sameDay ? `at ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
    const mins = Math.ceil(left / 60_000);
    const span = mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
    return `${when} (in ${span})`;
  }
  return limit.resetText;
}
