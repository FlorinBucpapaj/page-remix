import { describe, expect, it } from 'vitest';
import { dictationDraft, dictationText, removeFillers, spliceDictation } from '@/core/voiceText';

describe('removeFillers', () => {
  it('drops hesitation sounds and fixes capitals', () => {
    expect(removeFillers('Hello, this is a test. Um, search for cheap flights to Tokyo')).toBe('Hello, this is a test. Search for cheap flights to Tokyo');
    expect(removeFillers('um uh hello there')).toBe('Hello there');
    expect(removeFillers('I think, uh, we should go.')).toBe('I think, we should go.');
    expect(removeFillers('So erm, what about hmm tomorrow?')).toBe('So what about tomorrow?');
    expect(removeFillers('Hmm.')).toBe('');
  });
  it('keeps real words that contain filler letters', () => {
    expect(removeFillers('The umbrella is under the hummus, ahead of time.')).toBe('The umbrella is under the hummus, ahead of time.');
    expect(removeFillers('Uhm actually like so')).toBe('Actually like so');
  });
});

describe('dictationText', () => {
  it('joins committed and tentative text', () => {
    expect(dictationText('Hello', 'world')).toBe('Hello world');
    expect(dictationText('Hello ', 'world')).toBe('Hello world');
    expect(dictationText('', '')).toBe('');
    expect(dictationText('Um,', ' okay')).toBe('Okay');
  });
});

describe('dictationDraft', () => {
  it('preserves selected text on silence and restores it after a discarded preview', () => {
    const draft = dictationDraft('old text', 0, 3);
    expect(draft('old text', '', 0)?.value).toBe('old text');
    expect(draft('old text', 'New', 0)?.value).toBe('New text');
    expect(draft('New text', '', 3)?.value).toBe('old text');
  });

  it('keeps edits on either side when refining or discarding the preview', () => {
    const draft = dictationDraft('a ', 2, 2);
    expect(draft('a ', 'Dog', 2)?.value).toBe('a dog');
    expect(draft('a dog!', 'Cat', 6)?.value).toBe('a cat!');
    expect(draft('one cat!', '', 3)?.value).toBe('one !');
  });

  it('never rewrites a duplicate elsewhere or appends a second copy after a correction', () => {
    const draft = dictationDraft('Dog', 0, 0);
    expect(draft('Dog', 'Dog', 0)?.value).toBe('Dog Dog');
    expect(draft('Dig Dog', 'Dog food', 2)).toBeNull();
    expect(draft('Dig Dog', 'Dog food.', 2)).toBeNull();
  });

  it('preserves typing before the first preview', () => {
    const draft = dictationDraft('old', 0, 3);
    expect(draft('typed', 'Hello', 5)?.value).toBe('typed hello');
    expect(draft('typed hello', '', 11)?.value).toBe('typed');
  });
});

describe('spliceDictation', () => {
  it('adds spaces where words would run together', () => {
    expect(spliceDictation('', '', 'Hello')).toEqual({ value: 'Hello', caret: 5 });
    expect(spliceDictation('search', '', 'Cheap flights')).toEqual({ value: 'search cheap flights', caret: 20 });
    expect(spliceDictation('Done. ', '', 'Next one')).toEqual({ value: 'Done. Next one', caret: 14 });
    expect(spliceDictation('a ', 'b', 'Word')).toEqual({ value: 'a word b', caret: 7 });
    expect(spliceDictation('x', '.', 'Hi')).toEqual({ value: 'x hi.', caret: 4 });
  });
  it('keeps "I" capitalised mid-sentence', () => {
    expect(spliceDictation('and', '', 'I went')).toEqual({ value: 'and I went', caret: 10 });
  });
  it('leaves the box unchanged for no text', () => {
    expect(spliceDictation('ab', 'cd', '')).toEqual({ value: 'abcd', caret: 2 });
  });
});
