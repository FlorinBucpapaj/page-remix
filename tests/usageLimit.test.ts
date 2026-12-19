import { describe, expect, it } from 'vitest';
import { describeReset, parseSpan, parseUsageLimit } from '../src/core/usageLimit';

const NOW = new Date('2026-12-02T10:00:00').getTime();

describe('usage limits', () => {
  it('ignores other errors', () => {
    expect(parseUsageLimit('Stopped.', NOW)).toBeNull();
    expect(parseUsageLimit('Could not start codex: ENOENT', NOW)).toBeNull();
    expect(parseUsageLimit('', NOW)).toBeNull();
  });

  it('reads Codex "try again in …"', () => {
    const l = parseUsageLimit("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again in 2 days 3 hours 5 minutes.", NOW)!;
    expect(l.resetAt).toBe(NOW + 2 * 86_400_000 + 3 * 3_600_000 + 5 * 60_000);
  });

  it('reads Codex "try again at …"', () => {
    expect(parseUsageLimit("You've hit your usage limit. Try again at 3:45 PM.", NOW)).toEqual({ resetAt: null, resetText: '3:45 PM' });
  });

  it('reads Claude Code formats', () => {
    expect(parseUsageLimit('Claude AI usage limit reached|1750000000', NOW)).toEqual({ resetAt: 1_750_000_000_000, resetText: null });
    expect(parseUsageLimit('5-hour limit reached ∙ resets 3pm (Europe/Tirane)', NOW)).toEqual({ resetAt: null, resetText: '3pm (Europe/Tirane)' });
    expect(parseUsageLimit("You've hit your limit · resets 3pm", NOW)).toEqual({ resetAt: null, resetText: '3pm' });
  });

  it('recognizes limits without a reset time', () => {
    expect(parseUsageLimit('stream error: exceeded retry limit, last status: 429 Too Many Requests', NOW)).toEqual({ resetAt: null, resetText: null });
    expect(parseUsageLimit('Rate limit exceeded', NOW)).toEqual({ resetAt: null, resetText: null });
  });

  it('parses spans', () => {
    expect(parseSpan('3h 20m')).toBe(3 * 3_600_000 + 20 * 60_000);
    expect(parseSpan('47 minutes')).toBe(47 * 60_000);
    expect(parseSpan('soon')).toBe(0);
  });

  it('describes the reset', () => {
    expect(describeReset({ resetAt: NOW + 2 * 3_600_000 + 10 * 60_000, resetText: null }, NOW)).toMatch(/^at .+ \(in 2h 10m\)$/);
    expect(describeReset({ resetAt: NOW + 30 * 3_600_000, resetText: null }, NOW)).toMatch(/\(in 1d 6h\)$/);
    expect(describeReset({ resetAt: NOW - 1, resetText: null }, NOW)).toBe('now');
    expect(describeReset({ resetAt: null, resetText: '3pm' }, NOW)).toBe('3pm');
    expect(describeReset({ resetAt: null, resetText: null }, NOW)).toBeNull();
  });
});
