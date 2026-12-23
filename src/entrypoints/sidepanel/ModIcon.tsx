import type { Mod } from '@/core/schema';
import { IconBolt, IconBox, IconChart, IconEye, IconGlobe, IconGrid, IconHistory, IconLayers, IconLink, IconPencil, IconPin, IconPlay, IconStar } from './icons';

const symbols = {
  eye: IconEye, chart: IconChart, clock: IconHistory, layers: IconLayers, bolt: IconBolt, globe: IconGlobe,
  star: IconStar, link: IconLink, play: IconPlay, pin: IconPin, pencil: IconPencil, grid: IconGrid,
};

/** A mod's symbol in its tinted square, in lists and on the mod's page. */
export function ModIcon({ name }: { name?: Mod['icon'] }) {
  const Icon = name && Object.hasOwn(symbols, name) ? symbols[name] : IconBox;
  return <span className="mod-symbol" data-icon={name ?? 'default'}><Icon size={19} strokeWidth={1.7} /></span>;
}
