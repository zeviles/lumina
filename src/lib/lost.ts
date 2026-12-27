import { carryOn } from '../nav';
import { getState } from '../state';
import { takeLost } from './spot';
import { toast } from './toast';
import { formatTime } from './util';

/** After a crash or an ended task: straight back to where you were, if you want. */
export function offerLost() {
  const x = takeLost();
  if (!x) return;
  const h = getState().history.find((y) => y.mediaId === x.mediaId);
  if (x.mediaId < 0 && !(h?.extId && h.itemId)) return;
  const at = x.key === 'watch' ? `episode ${x.number}, ${formatTime(x.pos.t)}` : `chapter ${x.number}, page ${x.pos.page + 1}`;
  const route = x.mediaId < 0 ? ({ name: 'sourceItem', extId: h!.extId!, itemId: h!.itemId!, title: x.title, cover: h!.cover } as const) : undefined;
  toast(`Lumina closed unexpectedly. Your place in ${x.title} is safe: ${at}.`, 'info', { label: 'Carry on', run: () => carryOn(x.mediaId, x.number, route) }, 15_000);
}
