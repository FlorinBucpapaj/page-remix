import { describe, expect, it } from 'vitest';
import { matchCommands, slashQuery, type SlashCommand } from '../src/entrypoints/sidepanel/SlashMenu';

const cmd = (name: string, description: string, extra: Partial<SlashCommand> = {}): SlashCommand => ({ name, description, run: () => {}, ...extra });
const names = (list: SlashCommand[]) => list.map((c) => c.name);

describe('slashQuery', () => {
  it('returns the text after a lone slash', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/mo')).toBe('mo');
    expect(slashQuery('/Mode')).toBe('Mode');
    expect(slashQuery('/a-b_c.1')).toBe('a-b_c.1');
  });

  it('is null for anything that is not a whole "/word"', () => {
    expect(slashQuery('')).toBeNull();
    expect(slashQuery('hi')).toBeNull();
    expect(slashQuery('/mode x')).toBeNull();
    expect(slashQuery('/mode ')).toBeNull();
    expect(slashQuery('hi /x')).toBeNull();
    expect(slashQuery(' /x')).toBeNull();
    expect(slashQuery('/x\n')).toBeNull();
    expect(slashQuery('/\nx')).toBeNull();
    expect(slashQuery('/x\ty')).toBeNull();
  });
});

describe('matchCommands', () => {
  const cmds = [
    cmd('new', 'Start a new chat', { aliases: ['clear', 'reset'] }),
    cmd('model', 'Pick the model'),
    cmd('mode', 'Switch between ask and agent'),
    cmd('renew', 'Renew the session'),
    cmd('help', 'Show what the commands do'),
    cmd('stop', 'Stop the agent', { disabled: 'Nothing is running' }),
  ];

  it('returns every command in the given order for an empty query', () => {
    const all = matchCommands(cmds, '');
    expect(names(all)).toEqual(names(cmds));
    expect(all).not.toBe(cmds);
  });

  it('ranks exact name, name prefix, alias prefix, name substring, then description', () => {
    expect(names(matchCommands(cmds, 'mode'))).toEqual(['mode', 'model']);
    expect(names(matchCommands(cmds, 'new'))).toEqual(['new', 'renew']);
    const ranked = [
      cmd('zeta', 'about mod things'),
      cmd('remodel', 'x'),
      cmd('alpha', 'y', { aliases: ['modify'] }),
      cmd('modal', 'z'),
      cmd('mod', 'w'),
      cmd('other', 'nothing here'),
    ];
    expect(names(matchCommands(ranked, 'mod'))).toEqual(['mod', 'modal', 'alpha', 'remodel', 'zeta']);
  });

  it('matches aliases by prefix only', () => {
    expect(names(matchCommands(cmds, 'cle'))).toEqual(['new']);
    expect(names(matchCommands(cmds, 'lear'))).toEqual([]);
  });

  it('keeps the given order within a rank', () => {
    expect(names(matchCommands(cmds, 'mod'))).toEqual(['model', 'mode']);
    const reordered = [cmds[2], cmds[1]];
    expect(names(matchCommands(reordered, 'mod'))).toEqual(['mode', 'model']);
  });

  it('falls back to the description', () => {
    expect(names(matchCommands(cmds, 'chat'))).toEqual(['new']);
    expect(names(matchCommands(cmds, 'agent'))).toEqual(['mode', 'stop']);
  });

  it('is case-insensitive', () => {
    expect(names(matchCommands(cmds, 'MoDeL'))).toEqual(['model']);
    expect(names(matchCommands(cmds, 'RESET'))).toEqual(['new']);
    expect(names(matchCommands([cmd('Help', 'x')], 'help'))).toEqual(['Help']);
  });

  it('still lists disabled commands', () => {
    expect(names(matchCommands(cmds, 'st'))).toEqual(['stop', 'new']); // 'new' via "Start a new chat"
    expect(matchCommands(cmds, 'stop')[0].disabled).toBe('Nothing is running');
  });

  it('returns nothing when nothing matches', () => {
    expect(matchCommands(cmds, 'xyz')).toEqual([]);
  });
});
