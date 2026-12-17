import { CircleCheck, Hand, LoaderCircle, TriangleAlert } from 'lucide-react';
import { marketName } from '../ui.jsx';
const LIVE = ['active', 'update_pending', 'reserved'];
/** One plain sentence about where an item is: "Live on 4 of 5. Mercari needs you." marks: [{m, s, w}] */
export function where(marks = []) {
  const by = new Map(); for (const x of marks) if (!['draft', 'sold'].includes(x.s)) { const o = by.get(x.m); if (!o || LIVE.includes(x.s)) by.set(x.m, x); } const all = [...by.values()]; if (!all.length) return null;
  const live = all.filter(x => LIVE.includes(x.s) && x.w !== 'you'), bad = all.filter(x => ['failed', 'attention'].includes(x.s) || x.w === 'you'), busy = all.filter(x => !bad.includes(x) && !live.includes(x)); const list = a => a.map(x => marketName(x.m)).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return { tone: bad.length ? 'bad' : busy.length ? 'busy' : 'good', bad, text: [live.length === all.length ? (all.length === 1 ? `Live on ${marketName(all[0].m)}` : `Live on all ${all.length}`) : live.length ? `Live on ${live.length} of ${all.length}` : bad.length ? 'Not live yet' : '', busy.length && (bad.length ? '' : `${list(busy)} ${busy.length === 1 ? 'is' : 'are'} on the way`), bad.length && `${list(bad)} ${bad.length === 1 ? 'needs' : 'need'} you`].filter(Boolean).join('. ') };
}
export default function Where({ marks, onFix }) {
  const w = where(marks); if (!w) return null; const C = { good: CircleCheck, busy: LoaderCircle, bad: onFix ? Hand : TriangleAlert }[w.tone];
  return <span className={`where ${w.tone}`}><C size={15} aria-hidden="true" /><span>{w.text}</span></span>;
}
