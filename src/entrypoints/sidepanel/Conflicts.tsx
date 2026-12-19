import { KEEP_BOTH, type Conflict } from '@/core/conflicts';
import { setResolution } from '@/lib/storage';

/**
 * Two mods change the same thing: let the user pick, like resolving a merge
 * conflict. Until they do, the mod installed first wins.
 */
export function ConflictCard({ conflict }: { conflict: Conflict }) {
  const options = [
    ...conflict.options.map((o) => ({ id: o.id, label: o.label })),
    ...(conflict.canKeepBoth ? [{ id: KEEP_BOTH, label: 'Keep both' }] : []),
  ];
  return (
    <fieldset className={`conflict card${conflict.resolved ? '' : ' unresolved'}`}>
      <legend>{conflict.resolved ? 'Your choice' : 'Choose which change to keep'}</legend>
      <p className="small">{conflict.title}</p>
      {options.map((o) => (
        <label key={o.id} className="choice">
          <input
            type="radio"
            name={conflict.key}
            checked={conflict.chosen === o.id}
            onChange={() => void setResolution(conflict.key, o.id)}
          />
          <span>{o.label}</span>
        </label>
      ))}
      {!conflict.resolved && <p className="muted small">For now, the mod you installed first wins.</p>}
    </fieldset>
  );
}
