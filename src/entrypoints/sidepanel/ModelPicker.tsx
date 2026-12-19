/**
 * Model + reasoning picker for Ask AI: agents on the left, their models in
 * the middle, the reasoning levels of the chosen model on the right, and
 * speed / permission choices at the bottom.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ToolMode } from '@/lib/agentTools';
import { AgentMark, IconBolt, IconCheck, IconChevronDown, IconChevronUp, IconSearch, IconShield } from './icons';

export interface AgentModel {
  id: string;
  name: string;
  efforts: string[];
  defaultEffort: string | null;
  fast: boolean;
  fastLabel?: string | null;
}
export interface Agent {
  id: string;
  name: string;
  plan: string;
  available: boolean;
  version: string | null;
  loggedIn: boolean | null;
  models?: AgentModel[];
}
export interface Pick {
  agent: string;
  model: string | null;
  effort: string | null;
  fast: boolean;
}
export interface AiPrefs {
  agent?: string;
  picks: Record<string, { model?: string | null; effort?: string | null; fast?: boolean }>;
  mode: ToolMode;
}
export const DEFAULT_PREFS: AiPrefs = { picks: {}, mode: 'ask' };

const EFFORT_LABELS: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};
export const effortLabel = (e: string) => EFFORT_LABELS[e] ?? e;
const shortModel = (name: string) => name.replace(/^Claude /, '');

export const MODES: { id: ToolMode; label: string; chip: string; hint: string }[] = [
  { id: 'ask', label: 'Ask before acting', chip: 'Ask first', hint: 'Reads the page freely; asks you before each click, typing or navigation.' },
  { id: 'auto', label: 'Act without asking', chip: 'Auto', hint: 'Clicks, types and navigates in your tab on its own. You can stop it any time.' },
  { id: 'read', label: 'Read only', chip: 'Read only', hint: 'Can read the page and take screenshots, but not change anything.' },
  { id: 'off', label: 'Chat only', chip: 'Chat only', hint: 'No access to your tab beyond what you attach.' },
];

/** The effective choice: saved preferences, corrected for what is installed. */
export function resolvePick(agents: Agent[], prefs: AiPrefs): Pick | null {
  const usable = agents.filter((a) => a.available);
  const agent = usable.find((a) => a.id === prefs.agent) ?? usable[0];
  if (!agent) return null;
  const saved = prefs.picks[agent.id] ?? {};
  const models = agent.models ?? [];
  const model = models.find((m) => m.id === saved.model) ?? models[0] ?? null;
  const efforts = model?.efforts ?? [];
  const effort = saved.effort && efforts.includes(saved.effort) ? saved.effort : model?.defaultEffort ?? (efforts.includes('high') ? 'high' : efforts[0] ?? null);
  return { agent: agent.id, model: model?.id ?? null, effort, fast: !!saved.fast && !!model?.fast };
}

function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, close, ref]);
}

// ---------------------------------------------------------------- permission mode

export function ModeMenu({ mode, onChange, disabled, align = 'end' }: { mode: ToolMode; onChange: (m: ToolMode) => void; disabled?: boolean; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const cur = MODES.find((m) => m.id === mode) ?? MODES[0];
  return (
    <div className="mode-menu" ref={ref}>
      <button type="button" className={`chip mode-${mode}`} disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={cur.hint}>
        <IconShield size={13} />
        <span>{cur.chip}</span>
        <IconChevronUp size={12} />
      </button>
      {open && (
        <div className={`menu up align-${align}`} role="menu">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={m.id === mode}
              className="menu-item"
              onClick={() => {
                onChange(m.id);
                setOpen(false);
              }}
            >
              <span className="menu-text">
                <span>{m.label}</span>
                <span className="muted small">{m.hint}</span>
              </span>
              {m.id === mode && <IconCheck size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- picker

export function ModelPicker({
  agents,
  prefs,
  mode,
  disabled,
  onPick,
  onMode,
}: {
  agents: Agent[];
  prefs: AiPrefs;
  mode: ToolMode;
  disabled?: boolean;
  onPick: (p: Pick) => void;
  onMode: (m: ToolMode) => void;
}) {
  const current = resolvePick(agents, prefs)!;
  const [open, setOpen] = useState(false);
  const [rail, setRail] = useState(current.agent);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useDismiss(open, () => setOpen(false), ref);

  useEffect(() => {
    if (open) {
      setRail(current.agent);
      setQuery('');
      setShowAll(false);
      setTimeout(() => search.current?.focus(), 0);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // While browsing another agent, the columns show (and change) that agent's saved choice.
  const pick = (rail !== current.agent && resolvePick(agents, { ...prefs, agent: rail })) || current;
  const agent = agents.find((a) => a.id === pick.agent);
  const model = agent?.models?.find((m) => m.id === pick.model) ?? null;
  const railAgent = agents.find((a) => a.id === rail) ?? agent;
  const currentAgent = agents.find((a) => a.id === current.agent);
  const currentModel = currentAgent?.models?.find((m) => m.id === current.model) ?? null;
  const models = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = railAgent?.models ?? [];
    return q ? all.filter((m) => m.name.toLowerCase().includes(q) || m.id.includes(q)) : all;
  }, [railAgent, query]);
  const visible = showAll || query ? models : models.slice(0, 5);

  const choose = (agentId: string, m: AgentModel | null) => {
    const keep = pick.effort && m?.efforts.includes(pick.effort) ? pick.effort : m?.defaultEffort ?? (m?.efforts.includes('high') ? 'high' : m?.efforts[0] ?? null);
    onPick({ agent: agentId, model: m?.id ?? null, effort: keep, fast: pick.fast && !!m?.fast });
  };

  const label = currentModel
    ? `${shortModel(currentModel.name)}${current.effort ? ` ${effortLabel(current.effort)}` : ''}`
    : currentAgent?.name ?? 'Choose AI';

  return (
    <div className="picker" ref={ref}>
      <button
        type="button"
        className="picker-trigger"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={currentAgent ? `${currentAgent.name} · ${currentAgent.plan}` : undefined}
      >
        <AgentMark agent={current.agent} size={14} />
        <span>{label}</span>
        {current.fast && <IconBolt size={12} className="fast-mark" />}
        <IconChevronDown size={12} />
      </button>

      {open && (
        <div className="picker-pop" role="dialog" aria-label="Choose model and reasoning">
          <div className="picker-body">
            <div className="picker-rail" role="tablist" aria-label="AI">
              {agents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="tab"
                  aria-selected={a.id === railAgent?.id}
                  className={`rail-btn${a.id === railAgent?.id ? ' active' : ''}`}
                  disabled={!a.available}
                  title={a.available ? `${a.name}${a.version ? ` (${a.version})` : ''}` : `${a.name} isn't installed`}
                  onClick={() => {
                    setRail(a.id);
                    setShowAll(false);
                  }}
                >
                  <AgentMark agent={a.id} size={18} />
                </button>
              ))}
            </div>

            <div className="picker-models">
              <label className="picker-search">
                <IconSearch size={14} />
                <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models…" aria-label="Search models" />
              </label>
              <div className="model-list" role="listbox" aria-label={`${railAgent?.name} models`}>
                {railAgent?.loggedIn === false && <p className="warn small">{railAgent.name} isn't logged in. Run <code>{railAgent.id} login</code>.</p>}
                {!railAgent?.models?.length && (
                  <button type="button" role="option" aria-selected={pick.agent === railAgent?.id} className="model-row" onClick={() => railAgent && choose(railAgent.id, null)}>
                    <AgentMark agent={railAgent?.id ?? ''} size={14} />
                    <span className="model-name">{railAgent?.name} default model</span>
                    {pick.agent === railAgent?.id && <IconCheck size={14} />}
                  </button>
                )}
                {visible.map((m) => {
                  const selected = pick.agent === railAgent?.id && pick.model === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`model-row${selected ? ' selected' : ''}`}
                      onClick={() => choose(railAgent!.id, m)}
                    >
                      <AgentMark agent={railAgent!.id} size={14} />
                      <span className="model-name">{m.name}</span>
                      {m.fast && <IconBolt size={12} className="muted" aria-label="Fast available" />}
                      {selected && <IconCheck size={14} />}
                    </button>
                  );
                })}
                {!query && models.length > 5 && (
                  <button type="button" className="show-more" onClick={() => setShowAll((s) => !s)}>
                    {showAll ? 'Show less' : `Show more (${models.length - 5})`}
                  </button>
                )}
                {query && !models.length && <p className="muted small pad">No models match.</p>}
              </div>
            </div>

            <div className="picker-effort">
              <div className="effort-head">
                <span>Reasoning</span>
                <span className="muted">{model ? shortModel(model.name) : ''}</span>
              </div>
              {model?.efforts.length ? (
                model.efforts.map((e) => (
                  <button
                    key={e}
                    type="button"
                    role="menuitemradio"
                    aria-checked={pick.effort === e}
                    className="effort-row"
                    onClick={() => {
                      onPick({ ...pick, effort: e });
                      setOpen(false);
                    }}
                  >
                    <span>{effortLabel(e)}</span>
                    {model.defaultEffort === e && <span className="muted small">Default</span>}
                    {pick.effort === e && <IconCheck size={14} />}
                  </button>
                ))
              ) : (
                <p className="muted small pad">Uses the agent's own setting.</p>
              )}
            </div>
          </div>

          <div className="picker-foot">
            <div className="segmented" role="radiogroup" aria-label="Speed">
              <button type="button" role="radio" aria-checked={!pick.fast} className={!pick.fast ? 'on' : ''} onClick={() => onPick({ ...pick, fast: false })}>
                Standard
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={pick.fast}
                className={pick.fast ? 'on' : ''}
                disabled={!model?.fast}
                title={model?.fast ? model.fastLabel ?? 'Faster replies' : 'Not available for this model'}
                onClick={() => onPick({ ...pick, fast: true })}
              >
                <IconBolt size={12} /> Fast
              </button>
            </div>
            <ModeMenu mode={mode} onChange={onMode} />
          </div>
        </div>
      )}
    </div>
  );
}
