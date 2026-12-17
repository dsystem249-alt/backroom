import React, { useState } from 'react';
import { api, useApi, useDebounced, Sheet, Button, Field, Input, TextArea, Select, MoneyInput, Toggle, Search, Photo, Row, Segmented, toast, go, money, marketName, MARKETS, useBusy, Empty } from '../ui.jsx';

/** Pick one inventory item. Also used to match an unrecognized sale. */
export function ItemPicker({ initial = '', onPick, status = 'active' }) {
  const [q, setQ] = useState(initial), s = useDebounced(q), r = useApi('/items', { search: s, status, limit: 20 });
  return <div><Search value={q} onChange={setQ} placeholder="Search your items" data-autofocus /><div style={{ margin: '10px -18px 0' }}>{r.data?.items?.map(i => <Row key={i.id} onClick={() => onPick(i)} left={<Photo file={i.photo} size={48} />} title={i.title} sub={[i.sku, i.size && `Size ${i.size}`, `${i.available} available`].filter(Boolean).join(', ')} right={<span className="num">{money(i.target_price)}</span>} />)}{r.data && !r.data.items.length && <Empty icon="Search" title="No items match" body="Try fewer words, or search by SKU." />}</div></div>;
}
/** Record a sale in two steps: what sold, then for how much. Stock and other listings update as soon as it's saved. */
export default function SoldSheet({ item: given, open = true, onClose }) {
  // getRandomValues works on a phone connected over the home network, too.
  const [requestId] = useState(() => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join(''));
  const [item, setItem] = useState(given || null), [busy, run] = useBusy(), [err, setErr] = useState(null);
  const live = item?.listings?.find(l => ['active', 'update_pending', 'reserved'].includes(l.status));
  const [f, setF] = useState({ marketplace: live?.marketplace || 'other', price: live?.live_price ?? given?.target_price ?? null, quantity: 1, paid: true, handed_over: !live, external_id: '', buyer: '', ship_to: '', shipping_charged: null, shipping_cost: null });
  const set = p => setF(x => ({ ...x, ...p })); const local = f.marketplace === 'other';
  const choose = i => { setErr(null); setItem(i); const m = i.marks?.find(x => ['active', 'update_pending', 'reserved'].includes(x.s))?.m || 'other'; set({ price: i.target_price, quantity: 1, marketplace: m, handed_over: f.paid && m === 'other' }); };
  const save = extra => run(async () => { setErr(null); try { const o = await api('/orders', { body: { request_id: requestId, item_id: item.id, title: item.title, price: f.price, quantity: +f.quantity || 1, marketplace: f.marketplace, paid: f.paid, handed_over: f.handed_over, local: local || (f.marketplace === 'facebook' && f.handed_over), external_id: local ? undefined : f.external_id.trim() || undefined, buyer: f.buyer, ship_to: f.ship_to, shipping_charged: f.shipping_charged, shipping_cost: f.shipping_cost, tax: f.tax, marketplace_fee: f.marketplace_fee, processing_fee: f.processing_fee, ...extra } }); toast('Sale recorded', { action: { label: 'View order', onClick: () => go(`#/orders/${o.id}`) } }); onClose?.(o); } catch (e) { setErr(e); } });
  if (!open) return null; if (!item) return <Sheet open onClose={() => onClose?.()} title="What sold?"><ItemPicker onPick={choose} /></Sheet>;
  return <Sheet open onClose={() => onClose?.()} title="Record a sale" footer={<><Button onClick={() => onClose?.()}>Cancel</Button><Button kind="primary" busy={busy} disabled={f.price == null || !Number.isInteger(+f.quantity) || +f.quantity < 1} onClick={() => save()}>Record sale</Button></>}>
    <div className="stack"><div className="inline nowrap"><Photo file={item.photo || item.photos?.[0]?.file} size={56} /><div className="grow"><div className="strong">{item.title}</div><div className="small muted">{item.available} available, cost {money(item.purchase_cost)}</div></div>{!given && <Button size="s" kind="ghost" onClick={() => setItem(null)}>Change</Button>}</div>
      <div className="grid2"><Field label={+f.quantity > 1 ? "Price per item" : "Sold for"}><MoneyInput value={f.price} onChange={v => set({ price: v })} data-autofocus /></Field><Field label="Sold on"><Select value={f.marketplace} onChange={v => set({ marketplace: v, handed_over: f.paid && v === 'other' })} options={Object.keys(MARKETS).map(m => ({ value: m, label: marketName(m) }))} /></Field></div>
      {item.available > 1 && <Field label="How many"><Input type="number" min="1" max={item.available} inputMode="numeric" value={f.quantity} onChange={v => set({ quantity: v })} /></Field>}
      {+f.quantity > 1 && <p className="strong">Item total {money(f.price * +f.quantity)}</p>}
      <Toggle label="The buyer has paid" hint={f.paid ? undefined : 'It will wait in “Not paid” and won’t count as earnings yet.'} checked={f.paid} onChange={v => set({ paid: v, ...(v ? {} : { handed_over: false }) })} /><Toggle label="Already handed over" hint="Turn off if it still needs to be shipped." checked={f.handed_over} disabled={!f.paid} onChange={v => set({ handed_over: v })} />
      <details><summary className="link" style={{ cursor: 'pointer', padding: '8px 0' }}>Order details, shipping and fees</summary><div className="stack" style={{ marginTop: 10 }}>{!local && <Field label="Order number" hint="Helps Backroom recognize this sale if the marketplace reports it later."><Input value={f.external_id} onChange={v => set({ external_id: v })} /></Field>}<Field label="Buyer"><Input value={f.buyer} onChange={v => set({ buyer: v })} /></Field><Field label="Ship to"><TextArea rows={3} value={f.ship_to} onChange={v => set({ ship_to: v })} /></Field><div className="grid2"><Field label="Buyer paid for shipping"><MoneyInput value={f.shipping_charged} onChange={v => set({ shipping_charged: v })} /></Field><Field label="You paid for shipping"><MoneyInput value={f.shipping_cost} onChange={v => set({ shipping_cost: v })} /></Field></div>
        <div className="grid2">
          <Field label="Marketplace fee" hint="Leave blank to use the estimate."><MoneyInput value={f.marketplace_fee} onChange={v => set({ marketplace_fee: v })} /></Field>
          <Field label="Payment fee"><MoneyInput value={f.processing_fee} onChange={v => set({ processing_fee: v })} /></Field>
          <Field label="Sales tax" hint="Enter separately from the item price."><MoneyInput value={f.tax} onChange={v => set({ tax: v })} /></Field>
        </div>
      </div></details>
      {err && <div role="alert"><p className="bx-err">{err.message}</p>{err.order_id && <Button size="s" onClick={() => { onClose?.(); go(`#/orders/${err.order_id}`); }}>View saved order</Button>}
        {err.code === 'unavailable' && (f.handed_over
          ? <p>Check your inventory before recording a handoff.</p>
          : <Button size="s" busy={busy} onClick={() => save({ allow_oversell: true })}>Save as unfilled</Button>)}</div>}</div></Sheet>;
}
