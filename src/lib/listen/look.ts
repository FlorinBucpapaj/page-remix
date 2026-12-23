/** How an item looks, on the card over the video and in the side panel. */
import type { IconName } from '@/kit/icons';
import type { Tone } from '@/kit/ui';
import { VERDICT_LABEL, type ListenItem } from './protocol';

export interface ItemLook {
  icon: IconName;
  tone: Tone;
  title: string;
  /** the title takes the tone's colour: it is the result */
  toned: boolean;
}

export function itemLook(i: Pick<ListenItem, 'kind' | 'state' | 'verdict'>): ItemLook {
  const question = i.kind === 'question';
  if (i.state === 'failed') return { icon: 'alert', tone: 'bad', title: question ? "Couldn't answer this" : "Couldn't check this", toned: true };
  if (i.state === 'done' && i.verdict) {
    const [icon, tone]: [IconName, Tone] = /true/.test(i.verdict) ? ['check', 'good'] : i.verdict === 'false' ? ['x', 'bad'] : i.verdict === 'misleading' ? ['alert', 'caution'] : ['question', 'caution'];
    return { icon, tone, title: VERDICT_LABEL[i.verdict] ?? i.verdict, toned: true };
  }
  return { icon: question ? 'question' : 'quote', tone: 'accent', title: question ? (i.state === 'done' ? 'Answer' : 'Question') : 'Claim', toned: false };
}
