/**
 * Buttons and cards in Page Remix's look, for what the extension itself draws on
 * pages (live fact-check). Mods are free to look however they like on a page.
 */
import kitCss from './kit.css?raw';
import { iconSvg } from './icons';
import { paintOnPage, type Look } from './theme';
import themeCss from './theme.css?raw';

export type Tone = 'accent' | 'good' | 'bad' | 'caution' | 'quiet';

/** theme.css is written for the panel's :root; on a page the root is an element. */
export const KIT_CSS = `:host { all: initial; }\n${themeCss.replaceAll(':root', '.pr-root')}\n${kitCss}`;

export function el(tag: string, cls = '', ...children: (Node | string | null | undefined | false)[]): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...children.filter((c): c is Node | string => !!c));
  return n;
}
export function icon(name: string): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = iconSvg(name);
  return t.content.firstChild as SVGElement;
}
export const tile = (name: string, tone: Tone = 'accent') => el('span', `pr-tile tone-${tone}`, icon(name));

/** Styles in a shadow root, so the site and Page Remix can't disturb each other. Everything goes into `root`. */
export function styledRoot(host: HTMLElement, look: Look, open = false): HTMLElement {
  const shadow = host.attachShadow({ mode: open ? 'open' : 'closed' });
  const style = document.createElement('style');
  style.textContent = KIT_CSS;
  const root = el('div', 'pr-root');
  shadow.append(style, root);
  paintOnPage(root, look);
  return root;
}

export interface ButtonOptions {
  label: string;
  icon?: string;
  /** the one main action */
  primary?: boolean;
  title?: string;
  onClick?: (e: MouseEvent) => void;
}
export function button(o: ButtonOptions): HTMLButtonElement {
  const b = el('button', o.primary ? 'pr-button pr-primary' : 'pr-button', o.icon && icon(o.icon), o.label) as HTMLButtonElement;
  b.type = 'button';
  if (o.title) b.title = o.title;
  // the click is for this button, not for what the site has under or around it
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    o.onClick?.(e);
  });
  return b;
}
export function iconButton(name: string, label: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
  const b = button({ label: '', title: label, onClick });
  b.className = 'pr-icon-button';
  b.setAttribute('aria-label', label);
  b.append(icon(name));
  return b;
}
export function link(url: string, label?: string): HTMLAnchorElement {
  const a = el('a', 'pr-link') as HTMLAnchorElement;
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = label ?? new URL(url, location.href).host.replace(/^www\./, '');
  a.addEventListener('click', (e) => e.stopPropagation());
  return a;
}

export interface CardOptions {
  title: string;
  icon?: string;
  /** colours the icon; the title too, when `toned` */
  tone?: Tone;
  toned?: boolean;
  /** small and grey, above the text: what the card is about */
  about?: string;
  text?: string;
  /** anything else, below the text */
  content?: Node;
  /** shows a spinner with these words */
  busy?: string;
  actions?: (ButtonOptions | Node)[];
  link?: { url: string; label?: string };
  /** goes in the top right, before the close button */
  controls?: Node[];
  /** adds a close button */
  onClose?: () => void;
}
/** Draws the card into `box`, replacing what it showed before. */
export function fillCard(box: HTMLElement, o: CardOptions) {
  const tone = o.tone ?? 'accent';
  const head = el(
    'div',
    'pr-head',
    o.icon && tile(o.icon, tone),
    el('div', o.toned ? `pr-title pr-toned tone-${tone}` : 'pr-title', o.title),
    ...(o.controls ?? []),
    o.onClose && iconButton('x', 'Dismiss', o.onClose),
  );
  const actions = [...(o.actions ?? []).map((a) => (a instanceof Node ? a : button(a))), o.link && link(o.link.url, o.link.label)].filter((x): x is HTMLElement => !!x);
  box.replaceChildren(
    ...[
      head,
      o.about && el('div', 'pr-text pr-quiet', o.about),
      o.text && el('div', 'pr-text', o.text),
      o.content,
      o.busy && el('div', 'pr-actions pr-quiet', el('span', 'pr-spinner'), el('span', '', o.busy)),
      actions.length > 0 && el('div', 'pr-actions', ...actions),
    ].filter((x): x is HTMLElement => !!x),
  );
}
