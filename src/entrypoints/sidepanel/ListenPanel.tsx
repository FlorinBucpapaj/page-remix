/** Live fact-check in the side panel: what this tab's videos said, and the settings. */
import { useEffect, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { connectCompanion } from '@/lib/companion';
import { iconSvg } from '@/kit/icons';
import { itemLook } from '@/lib/listen/look';
import { tabKey, type ListenItem, type TabListen } from '@/lib/listen/protocol';
import { LISTEN_RANGES, type ListenPrefs } from '@/lib/storage';
import { usePrefs, type ActiveTab } from './hooks';
import { IconChevronDown } from './icons';
import { effortLabel, type Agent } from './ModelPicker';
import { Section, Segments } from './Section';
import { SpeechModel } from './SpeechModel';
import { timeAgo } from './util';
import './listenpanel.css';

type AgentId = 'claude' | 'codex';
interface Companion {
  state: 'checking' | 'missing' | 'old' | 'ready';
  agents: Agent[];
  speech?: { available: boolean; reason?: string; model?: string; download?: number };
  listen?: { local: boolean; decision?: string | null; preferred?: 'decision' | null; jevKey: 'saved' | 'environment' | null };
}

function useCompanion() {
  const [c, set] = useState<Companion>({ state: 'checking', agents: [] });
  const [port, setPort] = useState<ReturnType<typeof connectCompanion> | null>(null);
  useEffect(() => {
    let closed = false;
    const p = connectCompanion();
    p.onMessage.addListener((m: any) => {
      if (closed) return;
      if (m.type === 'hello') set({ state: m.listen ? 'ready' : 'old', agents: m.agents ?? [], speech: m.speech, listen: m.listen });
      else if (m.type === 'listenInfo') set((x) => ({ ...x, listen: { local: m.local, decision: m.decision, preferred: m.preferred, jevKey: m.jevKey } }));
    });
    p.onDisconnect.addListener(() => {
      void browser.runtime.lastError;
      if (!closed) set({ state: 'missing', agents: [] });
    });
    p.postMessage({ type: 'hello' });
    setPort(p);
    return () => {
      closed = true;
      p.disconnect();
    };
  }, []);
  return { ...c, refresh: () => port?.postMessage({ type: 'hello' }), saveKey: (key: string) => port?.postMessage({ type: 'listenKey', key }) };
}

function useTabListen(tabId: number | undefined): TabListen | null {
  const [t, set] = useState<TabListen | null>(null);
  useEffect(() => {
    set(null);
    if (tabId === undefined) return;
    const key = tabKey(tabId);
    void browser.storage.session.get(key).then((r) => set((r[key] as TabListen) ?? null));
    const on = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && key in changes) set((changes[key].newValue as TabListen) ?? null);
    };
    browser.storage.onChanged.addListener(on);
    return () => browser.storage.onChanged.removeListener(on);
  }, [tabId]);
  return t;
}

function Item({ item, onCheck }: { item: ListenItem; onCheck: () => void }) {
  const question = item.kind === 'question';
  const look = itemLook(item);
  const closed = item.state === 'done' || item.state === 'failed';
  return (
    <li className={item.state === 'failed' ? 'pr-card pr-bad' : 'pr-card'}>
      <div className="pr-head">
        <span className={`pr-tile tone-${look.tone}`} dangerouslySetInnerHTML={{ __html: iconSvg(look.icon) }} />
        <strong className={look.toned ? `pr-title pr-toned tone-${look.tone}` : 'pr-title'}>{look.title}</strong>
        <time className="pr-quiet" title={new Date(item.at).toLocaleString()}>{timeAgo(item.at)}</time>
      </div>
      <p className={closed ? 'pr-text pr-quiet' : 'pr-text'} title={item.said === item.text ? undefined : `As said: ${item.said}`}>{item.text}</p>
      {closed && <p className="pr-text">{item.state === 'done' ? item.answer : item.error}</p>}
      {item.state === 'checking' ? (
        <div className="pr-actions pr-quiet">
          <span className="pr-spinner" />
          <span>{question ? 'Looking up the answer…' : 'Checking…'}</span>
        </div>
      ) : item.state === 'done' ? (
        item.source && (
          <div className="pr-actions">
            <a className="pr-link" href={item.source} target="_blank" rel="noopener noreferrer">
              {new URL(item.source).host.replace(/^www\./, '')}
            </a>
          </div>
        )
      ) : (
        <div className="pr-actions">
          <button className="pr-button" onClick={onCheck}>
            {item.state === 'failed' ? 'Try again' : question ? 'Answer' : 'Fact-check'}
          </button>
        </div>
      )}
    </li>
  );
}

/** One of several, each with what it costs; the chosen one explains itself. */
function Choice<T extends string>({ name, label, value, options, onChange }: { name: string; label: string; value: T; options: { id: T; label: string; tag: string; hint: ReactNode; disabled?: boolean }[]; onChange: (v: T) => void }) {
  return (
    <div className="listen-choices" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.id} className={o.disabled ? 'off' : value === o.id ? 'on' : ''}>
          <input type="radio" name={name} checked={value === o.id} disabled={o.disabled && value !== o.id} onChange={() => onChange(o.id)} />
          <span className="listen-choice">
            <span>{o.label}</span>
            <span className="small muted">{o.tag}</span>
            {value === o.id && <span className="small muted listen-hint">{o.hint}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function Amount({ label, unit, value, range, onChange }: { label: string; unit: string; value: number; range: readonly [number, number]; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const save = () => {
    const n = Math.min(range[1], Math.max(range[0], Math.round(Number(text))));
    if (text.trim() && Number.isFinite(n)) {
      setText(String(n));
      if (n !== value) onChange(n);
    } else setText(String(value));
  };
  return (
    <label className="set-number">
      <span>{label}</span>
      <span className="set-number-input">
        <input type="number" min={range[0]} max={range[1]} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
        <span className="muted">{unit}</span>
      </span>
    </label>
  );
}

/** names of PICK_DEFAULTS and CHECK_DEFAULTS (lib/listen/background.ts) */
const DEFAULT_NAME: Record<AgentId, string> = { claude: 'Claude Haiku', codex: 'GPT Luna' };

function ModelSelect({ label, id, agent, value, onChange }: { label: string; id: AgentId; agent: Agent | undefined; value: string | null; onChange: (v: string | null) => void }) {
  const models = agent?.models ?? [];
  return (
    <label className="set-number">
      <span>{label}</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{DEFAULT_NAME[id]} (default)</option>
        {value && !models.some((m) => m.id === value) && <option value={value}>{value}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function KeyField({ found, onSave }: { found: 'saved' | 'environment' | null; onSave: (key: string) => void }) {
  const [key, setKey] = useState('');
  return (
    <form
      className="listen-key"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) onSave(key.trim());
        setKey('');
      }}
    >
      <p className="small muted">
        {found === 'saved'
          ? 'Your TypeSafe API key is saved on this computer.'
          : found === 'environment'
            ? 'Using the TYPESAFE_API_KEY set on this computer.'
            : 'Needs a TypeSafe API key. It is saved in a file on this computer, not in the browser.'}
      </p>
      <div className="row">
        <input type="password" autoComplete="off" value={key} placeholder={found ? 'Replace the key' : 'API key'} aria-label="TypeSafe API key" onChange={(e) => setKey(e.target.value)} />
        <button type="submit" disabled={!key.trim()}>
          Save
        </button>
        {found === 'saved' && (
          <button type="button" onClick={() => onSave('')}>
            Remove
          </button>
        )}
      </div>
    </form>
  );
}

/** items shown at first, so the settings stay within reach */
const FEW = 3;

export function ListenPanel({ active, enabled }: { active: ActiveTab | null; enabled: boolean }) {
  const [prefs, setPrefs] = usePrefs();
  const l = prefs.listen;
  const set = (p: Partial<ListenPrefs>) => setPrefs({ listen: p });
  const tab = useTabListen(active?.tabId);
  const companion = useCompanion();
  const agent = (id: AgentId) => companion.agents.find((a) => a.id === id);
  const missing = (id: AgentId) => companion.state === 'ready' && !agent(id)?.available;
  const host = active?.origin ? new URL(active.origin).host : null;
  const items = [...(tab?.items ?? [])].filter((i) => i.state !== 'dismissed').reverse();
  const [all, setAll] = useState(false);
  const checker = agent(l.checker.agent);
  const efforts = (checker?.models ?? []).find((m) => m.id === l.checker.model)?.efforts ?? ['low', 'medium', 'high'];

  const trouble =
    companion.state === 'missing'
      ? 'Live fact-check needs the Page Remix companion app. Set it up from Ask AI.'
      : companion.state === 'old'
        ? 'Update the companion app to use live fact-check.'
        : companion.state === 'ready' && !companion.speech?.available && companion.speech?.reason !== 'model'
          ? 'This companion has no speech engine. Install the latest companion again.'
          : '';

  const local = companion.state === 'ready' ? companion.listen : null;
  /** the companion decides the same way (readOptions in listen.mjs) */
  const detector = !l.detectorChosen && local?.preferred ? local.preferred : l.detector;
  return (
    <div className="listen-panel">
      {trouble && <p className="warn small">{trouble}</p>}
      {companion.state === 'ready' && companion.speech?.reason === 'model' && <SpeechModel size={companion.speech.download} onDone={companion.refresh} />}

      <Section
        title="Heard in this tab"
        aside={
          <span className="listen-aside small muted">
            {!!tab?.listening && <span className="set-live on">Listening</span>}
            {items.length > 0 && active && (
              <button className="link" onClick={() => void browser.runtime.sendMessage({ type: 'listen:clear', tabId: active.tabId })}>
                Clear
              </button>
            )}
          </span>
        }
      >
        {tab?.problem && <p className="warn small">{tab.problem}</p>}
        <p className="small muted" aria-label={tab?.listening ? 'Last words heard' : undefined}>
          {tab?.listening ? (tab.heard ? `…${tab.heard.trim().slice(-160)}` : 'Waiting for someone to speak…') : enabled ? 'Move the pointer over a video and click Listen. Reload pages that were already open.' : 'This mod is paused.'}
        </p>
      </Section>
      {items.length > 0 ? (
        <ul className="listen-list">
          {(all ? items : items.slice(0, FEW)).map((i) => (
            <Item key={i.id} item={i} onCheck={() => void browser.runtime.sendMessage({ type: 'listen:check', tabId: active!.tabId, id: i.id })} />
          ))}
        </ul>
      ) : null}
      {items.length > FEW && (
        <button className="listen-more" aria-expanded={all} onClick={() => setAll(!all)}>
          <IconChevronDown size={14} className={all ? 'set-chevron open' : 'set-chevron'} />
          {all ? 'Show fewer' : `Show ${items.length - FEW} more`}
        </button>
      )}

      <Section title="Start listening">
        <Segments
          name="listen-start"
          label="Start listening"
          value={l.start}
          onChange={(start) => set({ start })}
          options={[
            { id: 'button', label: 'When I click' },
            { id: 'auto', label: 'By itself' },
          ]}
        />
        <p className="small muted set-hint">
          {l.start === 'auto' ? 'On every video with sound. Uses more of your plan. Muted videos and small previews are left alone.' : 'With the Listen button on a video. Starting by itself uses more of your plan.'}
        </p>
        {l.start === 'button' && host && (
          <Check
            label={`Always start by itself on ${host}`}
            value={l.autoSites.includes(host)}
            onChange={(on) => set({ autoSites: on ? [...l.autoSites, host] : l.autoSites.filter((h) => h !== host) })}
          />
        )}
      </Section>

      <Section title="Find">
        <div className="listen-pair">
          <Check label="Claims" value={l.claims} onChange={(claims) => set({ claims })} />
          <Check label="Questions" value={l.questions} onChange={(questions) => set({ questions })} />
        </div>
        <Choice
          name="listen-detector"
          label="Found by"
          value={detector}
          onChange={(detector) => set({ detector, detectorChosen: true })}
          options={[
            { id: 'claude', label: 'Claude, small model', tag: missing('claude') ? 'Not found' : 'Your plan', disabled: missing('claude'), hint: missing('claude') ? 'Claude Code was not found on this computer.' : 'Rewrites each claim so it reads well.' },
            { id: 'codex', label: 'ChatGPT, small model', tag: missing('codex') ? 'Not found' : 'Your plan', disabled: missing('codex'), hint: missing('codex') ? 'Codex was not found on this computer.' : 'Like Claude, but slower to answer.' },
            { id: 'jev', label: 'Decision model (TypeSafe Jev)', tag: '1¢ an hour', hint: 'The quickest online option. Shows sentences as they were said.' },
            { id: 'decision', label: 'On this computer, decision model', tag: local && !local.decision ? 'Not installed' : 'Free', disabled: !!local && !local.decision, hint: `The transcript stays here until you check something. Uses the graphics card while it listens.${local?.decision ? ` Model: ${local.decision}.` : ''}` },
            { id: 'local', label: 'On this computer, small model', tag: local && !local.local ? 'Not installed' : 'Free', disabled: !!local && !local.local, hint: 'Also private. Needs no graphics card, but misses more claims.' },
          ]}
        />
        {detector === 'jev' && companion.state === 'ready' && <KeyField found={companion.listen?.jevKey ?? null} onSave={companion.saveKey} />}
        {(detector === 'claude' || detector === 'codex') && (
          <div className="set-grid">
            <ModelSelect label="Model" id={detector} agent={agent(detector)} value={l.pickModel[detector]} onChange={(m) => set({ pickModel: { ...l.pickModel, [detector]: m } })} />
            <Amount label="Ask it every" unit="seconds" value={l.everySeconds} range={LISTEN_RANGES.everySeconds} onChange={(everySeconds) => set({ everySeconds })} />
            <p className="small muted set-hint">Questions are sent sooner. A longer wait uses less of your plan.</p>
          </div>
        )}
      </Section>

      <Section title="Check and answer">
        <div className="set-grid">
          <Check label="Answer questions without asking me" value={l.autoAnswer} onChange={(autoAnswer) => set({ autoAnswer })} />
          <Check label="Fact-check claims without asking me" value={l.autoCheck} onChange={(autoCheck) => set({ autoCheck })} />
          {(l.autoAnswer || l.autoCheck) && (
            <Amount label="At most" unit="an hour" value={l.autoPerHour} range={LISTEN_RANGES.autoPerHour} onChange={(autoPerHour) => set({ autoPerHour })} />
          )}
          <Check label="Search the web" value={l.web} onChange={(web) => set({ web })} />
        </div>
        <div className="set-grid listen-group">
          <label className="set-number">
            <span>Use</span>
            <select value={l.checker.agent} onChange={(e) => set({ checker: { agent: e.target.value as AgentId, model: null, effort: null } })}>
              <option value="claude">Claude{missing('claude') ? ' (not found)' : ''}</option>
              <option value="codex">ChatGPT (Codex){missing('codex') ? ' (not found)' : ''}</option>
            </select>
          </label>
          <ModelSelect label="Model" id={l.checker.agent} agent={checker} value={l.checker.model} onChange={(model) => set({ checker: { ...l.checker, model, effort: null } })} />
          <label className="set-number">
            <span>Reasoning</span>
            <select value={l.checker.effort ?? 'low'} onChange={(e) => set({ checker: { ...l.checker, effort: e.target.value } })}>
              {efforts.map((e) => (
                <option key={e} value={e}>
                  {effortLabel(e)}
                </option>
              ))}
            </select>
          </label>
          <p className="small muted set-hint">Claude Haiku is the default because it answers faster: about 9 seconds in our test, against 14 for ChatGPT’s Luna. Both were as accurate.</p>
        </div>
        <div className="set-grid listen-group">
          <label className="set-number">
            <span>Send a picture</span>
            <select className="listen-short" value={l.picture} onChange={(e) => set({ picture: e.target.value as ListenPrefs['picture'] })}>
              <option value="never">Never</option>
              <option value="pointing">When it's about the screen</option>
              <option value="always">Always</option>
            </select>
          </label>
          <p className="small muted set-hint">
            {l.picture === 'pointing' ? 'For words like "this one here" or "as you can see". ' : ''}
            Shows the AI the video at that moment, including anyone in it. Uses about a quarter more of your plan per check.
          </p>
        </div>
      </Section>

      <Section title="Show">
        <Segments
          name="listen-show"
          label="Show cards"
          value={l.show}
          onChange={(show) => set({ show })}
          options={[
            { id: 'over', label: 'Over video' },
            { id: 'beside', label: 'Beside it' },
            { id: 'panel', label: 'Panel only' },
          ]}
        />
        {l.show === 'beside' && <p className="small muted set-hint">Over the video when there is no room, and in fullscreen.</p>}
        {l.show !== 'panel' && (
          <div className="set-grid listen-group">
            <label className="set-number">
              <span>Corner</span>
              <select value={l.corner} onChange={(e) => set({ corner: e.target.value as ListenPrefs['corner'] })}>
                <option value="top-left">Top left</option>
                <option value="top-right">Top right</option>
                <option value="bottom-left">Bottom left</option>
                <option value="bottom-right">Bottom right</option>
              </select>
            </label>
            <Amount label="Hide a card after" unit="seconds" value={l.cardSeconds} range={LISTEN_RANGES.cardSeconds} onChange={(cardSeconds) => set({ cardSeconds })} />
            <p className="small muted set-hint">0 keeps cards until you dismiss them.</p>
          </div>
        )}
      </Section>

      <p className="small muted listen-foot">
        The sound is turned into text on this computer and never saved.{' '}
        {detector === 'local' || detector === 'decision' ? 'Only what you check is sent to the model you chose, with the words around it and the video’s title and channel.' : 'The text is sent to the model that finds claims. What you check goes to the model that answers, with the words around it and the video’s title and channel.'}
      </p>
    </div>
  );
}
