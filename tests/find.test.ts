import { describe, expect, it } from 'vitest';
import { findMatches, isFindShortcut } from '../src/entrypoints/sidepanel/FindBar';

const slices = (text: string, query: string) => findMatches(text, query).map(([s, e]) => text.slice(s, e));

describe('findMatches', () => {
  it('returns [] for an empty or whitespace-only query', () => {
    expect(findMatches('hello world', '')).toEqual([]);
    expect(findMatches('hello world', ' ')).toEqual([]);
    expect(findMatches('hello world', ' \t\n ')).toEqual([]);
  });

  it('returns [] for empty text or no match', () => {
    expect(findMatches('', 'a')).toEqual([]);
    expect(findMatches('hello', 'xyz')).toEqual([]);
    expect(findMatches('hel', 'hello')).toEqual([]);
  });

  it('finds every occurrence with end-exclusive offsets', () => {
    expect(findMatches('one two one', 'one')).toEqual([
      [0, 3],
      [8, 11],
    ]);
    expect(findMatches('abc', 'abc')).toEqual([[0, 3]]);
  });

  it('is case-insensitive', () => {
    expect(slices('Hello HELLO hello hElLo', 'hello')).toEqual(['Hello', 'HELLO', 'hello', 'hElLo']);
    expect(slices('hello', 'HELLO')).toEqual(['hello']);
  });

  it('never returns overlapping matches', () => {
    expect(findMatches('aaaa', 'aa')).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(findMatches('aaa', 'aa')).toEqual([[0, 2]]);
    expect(findMatches('abababa', 'aba')).toEqual([
      [0, 3],
      [4, 7],
    ]);
  });

  it('ignores diacritics in the text and the query', () => {
    expect(slices('Café crème', 'cafe')).toEqual(['Café']);
    expect(slices('CAFE', 'café')).toEqual(['CAFE']);
    expect(slices('naïve Ångström', 'angstrom')).toEqual(['Ångström']);
    expect(slices('Ţară şi ţară', 'tara')).toEqual(['Ţară', 'ţară']);
  });

  it('maps back to the original offsets when the text has decomposed marks', () => {
    const text = `cafe${String.fromCharCode(0x301)} au lait`; // "café" written as e + combining acute
    expect(text).toHaveLength(13);
    expect(findMatches(text, 'café')).toEqual([[0, 5]]);
    expect(findMatches(text, 'cafe')).toEqual([[0, 5]]); // the trailing mark belongs to the match
    expect(findMatches(text, 'au')).toEqual([[6, 8]]);
  });

  it('handles characters whose lowercase form is longer', () => {
    // "İ".toLowerCase() is "i" + U+0307
    expect(findMatches('İstanbul', 'istanbul')).toEqual([[0, 8]]);
  });

  it('keeps offsets right around astral characters', () => {
    const text = 'a😀b 😀 B';
    expect(findMatches(text, 'b')).toEqual([
      [3, 4],
      [8, 9],
    ]);
    expect(slices(text, '😀')).toEqual(['😀', '😀']);
  });

  it('treats any whitespace run as one space', () => {
    expect(slices('foo\n   bar', 'foo bar')).toEqual(['foo\n   bar']);
    expect(slices('foo bar', 'foo   bar')).toEqual(['foo bar']);
    expect(findMatches('foobar', 'foo bar')).toEqual([]);
  });

  it('does not trim a query with surrounding spaces', () => {
    expect(slices('cat concat cat', ' cat')).toEqual([' cat']);
    expect(slices('cat concat cat', 'cat ')).toEqual(['cat ', 'cat ']); // the second one ends "concat"
  });

  it('matches punctuation and regex metacharacters literally', () => {
    expect(slices('a.b a*b (x)', '.')).toEqual(['.']);
    expect(slices('a.b a*b (x)', '(x)')).toEqual(['(x)']);
    expect(findMatches('abc', '.*')).toEqual([]);
  });

  it('gives the same results for repeated calls on the same text', () => {
    const text = 'Repeat repeat REPEAT';
    expect(findMatches(text, 'repeat')).toHaveLength(3);
    expect(findMatches(text, 'peat')).toEqual([
      [2, 6],
      [9, 13],
      [16, 20],
    ]);
    expect(findMatches('other text', 'repeat')).toEqual([]);
  });
});

describe('isFindShortcut', () => {
  const key = (k: Partial<KeyboardEvent>) => ({ key: 'f', code: 'KeyF', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...k });

  it('accepts Ctrl+F and Cmd+F', () => {
    expect(isFindShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isFindShortcut(key({ metaKey: true }))).toBe(true);
    expect(isFindShortcut(key({ ctrlKey: true, key: 'F' }))).toBe(true);
    expect(isFindShortcut(key({ ctrlKey: true, key: 'а' }))).toBe(true); // non-Latin layout, same physical key
  });

  it('rejects plain F and other modifier combos', () => {
    expect(isFindShortcut(key({}))).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, key: 'g', code: 'KeyG' }))).toBe(false);
  });
});
