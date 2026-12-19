import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './slashmenu.css';

/** One entry in the composer's "/" menu. */
export interface SlashCommand {
  /** without the slash, e.g. 'new' */
  name: string;
  aliases?: string[];
  description: string;
  icon?: React.ReactNode;
  /** set when not available right now; shown greyed out with this as the reason, not runnable */
  disabled?: string;
  run: () => void;
}

/**
 * The command query when the whole input is "/" plus zero or more non-space characters
 * ("/" → "", "/mo" → "mo"); otherwise null ("/mode x", "hi /x", " /x", "/x\n").
 */
export function slashQuery(input: string): string | null {
  const m = /^\/(\S*)$/.exec(input);
  return m ? m[1] : null;
}

/**
 * Commands matching `query`, case-insensitively, best first: exact name, name prefix,
 * alias prefix, name substring, description substring. Ties keep the given order.
 * Disabled commands are listed too. An empty query returns every command in order.
 */
export function matchCommands(cmds: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return cmds.slice();
  const rank = (c: SlashCommand): number => {
    const name = c.name.toLowerCase();
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (c.aliases?.some((a) => a.toLowerCase().startsWith(q))) return 2;
    if (name.includes(q)) return 3;
    if (c.description.toLowerCase().includes(q)) return 4;
    return -1;
  };
  return cmds
    .map((c, i) => ({ c, i, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}

const firstEnabled = (list: SlashCommand[]) => list.findIndex((c) => !c.disabled);

/** Next enabled index from `from` in direction `dir`, wrapping around; -1 when none is enabled. */
function stepEnabled(list: SlashCommand[], from: number, dir: 1 | -1): number {
  const n = list.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (!list[i].disabled) return i;
  }
  return -1;
}

export interface SlashMenuProps {
  'aria-controls'?: string;
  'aria-activedescendant'?: string;
  'aria-expanded': boolean;
  'aria-autocomplete': 'list';
}

/**
 * A "/" command menu for a textarea. Render `menu` inside the composer form (it is
 * positioned above it), call `onKeyDown` first in the textarea's key handler and stop
 * when it returns true, and spread `textareaProps` on the textarea.
 */
export function useSlashMenu({
  input,
  setInput,
  commands,
}: {
  input: string;
  setInput: (s: string) => void;
  commands: SlashCommand[];
}): {
  open: boolean;
  menu: React.ReactNode;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  textareaProps: SlashMenuProps;
} {
  const query = slashQuery(input);
  const listId = useId();
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Escape dismisses the menu until the input stops being a slash query
  const [dismissed, setDismissed] = useState(false);
  if (dismissed && query === null) setDismissed(false);
  const open = query !== null && !dismissed;

  const matches = useMemo(() => (query === null ? [] : matchCommands(commands, query)), [commands, query]);

  // the highlight belongs to one query; a new query starts at the first enabled match
  const [sel, setSel] = useState<{ q: string | null; i: number }>({ q: null, i: -1 });
  const active = sel.q === query && sel.i >= 0 && sel.i < matches.length && !matches[sel.i].disabled ? sel.i : firstEnabled(matches);
  const optionId = (i: number) => `${listId}-opt-${i}`;

  useLayoutEffect(() => {
    if (open && active >= 0) optionRefs.current[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active, query]);

  const runAt = (i: number) => {
    const cmd = matches[i];
    if (!cmd || cmd.disabled) return;
    setInput('');
    cmd.run();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      setDismissed(true);
      return true;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (active < 0) return false; // nothing runnable: let ↑/↓ do their usual thing
      e.preventDefault();
      setSel({ q: query, i: stepEnabled(matches, active, e.key === 'ArrowDown' ? 1 : -1) });
      return true;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      // no match: Enter sends the text as a message and Tab moves focus as usual
      if (!matches.length) return false;
      e.preventDefault();
      runAt(active); // every match disabled: swallow the key, nothing to run
      return true;
    }
    return false;
  };

  const textareaProps: SlashMenuProps = {
    'aria-expanded': open,
    'aria-autocomplete': 'list',
    ...(open ? { 'aria-controls': listId } : {}),
    ...(open && active >= 0 ? { 'aria-activedescendant': optionId(active) } : {}),
  };

  const menu = open ? (
    <div className="slash-menu">
      <div className="slash-menu-head">Commands</div>
      <div className="slash-menu-list" role="listbox" id={listId} aria-label="Commands">
        {matches.length === 0 ? (
          <div className="slash-menu-empty">No command matches /{query}</div>
        ) : (
          matches.map((c, i) => (
            <div
              key={c.name}
              ref={(el) => {
                optionRefs.current[i] = el;
              }}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              aria-disabled={c.disabled ? true : undefined}
              title={c.disabled}
              className={`slash-menu-item${i === active ? ' active' : ''}${c.disabled ? ' disabled' : ''}`}
              onMouseEnter={() => !c.disabled && setSel({ q: query, i })}
              onMouseDown={(e) => e.preventDefault()} // keep focus in the textarea
              onClick={() => runAt(i)}
            >
              {c.icon != null && (
                <span className="slash-menu-icon" aria-hidden="true">
                  {c.icon}
                </span>
              )}
              <span className="slash-menu-name">/{c.name}</span>
              <span className="slash-menu-desc">{c.disabled || c.description}</span>
            </div>
          ))
        )}
      </div>
      <div className="slash-menu-foot">{matches.length ? '↑↓ to choose · Enter to run · Esc to close' : 'Enter to send as a message · Esc to close'}</div>
    </div>
  ) : null;

  return { open, menu, onKeyDown, textareaProps };
}
