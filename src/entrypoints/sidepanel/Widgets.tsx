import { formatValue } from '@/core/format';
import type { Primitive, Row, Widget } from '@/core/schema';
import { aggregate } from '@/core/transform';

export type LinkFor = (template: string, row: Row) => string | null;

interface Props {
  widget: Widget;
  data: Record<string, Row[]>;
  linkFor: LinkFor;
}

const num = (v: Primitive | undefined) => (typeof v === 'number' ? v : Number(v) || 0);

function Empty({ text }: { text?: string }) {
  return <p className="empty">{text ?? 'No data yet.'}</p>;
}

function MaybeLink({ href, children }: { href: string | null; children: React.ReactNode }) {
  return href ? (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}

export function WidgetView({ widget: w, data, linkFor }: Props) {
  switch (w.type) {
    case 'text':
      return <p className="note">{w.text}</p>;

    case 'kpis':
      return (
        <div className="kpis">
          {w.items.map((k, i) => (
            <div className="kpi" key={i}>
              <div className="kpi-value">{formatValue(aggregate(data[k.dataset] ?? [], k.value), k.format ?? 'number')}</div>
              <div className="kpi-label">{k.label}</div>
            </div>
          ))}
        </div>
      );

    case 'bar': {
      const rows = data[w.dataset] ?? [];
      const max = Math.max(1, ...rows.map((r) => num(r[w.value])));
      return (
        <figure className="widget">
          <figcaption>{w.title}</figcaption>
          {rows.length === 0 ? (
            <Empty text={w.empty} />
          ) : (
            <ol className="bars">
              {rows.map((r, i) => (
                <li key={i}>
                  <div className="bar-head">
                    <span className="bar-label">
                      <MaybeLink href={w.link ? linkFor(w.link, r) : null}>{formatValue(r[w.label])}</MaybeLink>
                    </span>
                    <span className="bar-value">{formatValue(r[w.value], w.format ?? 'number')}</span>
                  </div>
                  <div className="bar-track" aria-hidden="true">
                    <div className="bar-fill" style={{ width: `${(num(r[w.value]) / max) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ol>
          )}
        </figure>
      );
    }

    case 'columns': {
      const rows = data[w.dataset] ?? [];
      const max = Math.max(1, ...rows.map((r) => num(r[w.value])));
      const every = rows.length > 12 ? Math.ceil(rows.length / 8) : 1;
      return (
        <figure className="widget">
          <figcaption>{w.title}</figcaption>
          {rows.length === 0 ? (
            <Empty text={w.empty} />
          ) : (
            <div className="columns" role="list">
              {rows.map((r, i) => {
                const label = formatValue(r[w.label], w.labelFormat ?? 'text');
                const value = formatValue(r[w.value], w.format ?? 'number');
                return (
                  <div className="col" role="listitem" key={i} title={`${label}: ${value}`} aria-label={`${label}: ${value}`}>
                    <div className="col-bar-wrap">
                      <div className="col-bar" style={{ height: `${Math.max(2, (num(r[w.value]) / max) * 100)}%` }} />
                    </div>
                    <div className="col-label">{i % every === 0 ? label : ''}</div>
                  </div>
                );
              })}
            </div>
          )}
        </figure>
      );
    }

    case 'table': {
      const rows = (data[w.dataset] ?? []).slice(0, w.limit ?? 100);
      return (
        <figure className="widget">
          <figcaption>{w.title}</figcaption>
          {rows.length === 0 ? (
            <Empty text={w.empty} />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {w.columns.map((c) => (
                      <th key={c.field} className={c.format && c.format !== 'text' ? 'num' : ''}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {w.columns.map((c) => (
                        <td key={c.field} className={c.format && c.format !== 'text' ? 'num' : ''}>
                          <MaybeLink href={c.link ? linkFor(c.link, r) : null}>{formatValue(r[c.field], c.format ?? 'text')}</MaybeLink>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </figure>
      );
    }
  }
}
