/** Parts that Settings and every mod's page are made of, so they all look alike. */
import type { ReactNode } from 'react';
import { IconChevronDown } from './icons';

/** A small heading with a card under it. */
export function Section({
  title,
  children,
  aside,
  open,
  onToggle,
}: {
  title?: string;
  children: ReactNode;
  aside?: ReactNode;
  /** given: the section can be collapsed */
  open?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const collapsible = open !== undefined && !!onToggle;
  const id = title && `set-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section className="set-section" aria-label={title}>
      {title && (
        <div className="set-head">
          {collapsible ? (
            <h3>
              <button className="set-toggle" aria-expanded={open} aria-controls={id} onClick={() => onToggle(!open)}>
                <IconChevronDown size={14} className={open ? 'set-chevron open' : 'set-chevron'} />
                {title}
              </button>
            </h3>
          ) : (
            <h3>{title}</h3>
          )}
          {aside}
        </div>
      )}
      {(!collapsible || open) && (
        <div className="set-body" id={id}>
          {children}
        </div>
      )}
    </section>
  );
}

/** A few short choices next to each other, one of them on. */
export function Segments<T extends string>({ name, label, value, options, disabled, onChange }: { name: string; label: string; value: T; options: readonly { id: T; label: string }[]; disabled?: boolean; onChange: (v: T) => void }) {
  return (
    <div className="panel-theme-options" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.id}>
          <input type="radio" name={name} disabled={disabled} checked={value === o.id} onChange={() => onChange(o.id)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}
