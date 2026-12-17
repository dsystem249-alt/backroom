import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { fmtDate, marketName } from '../ui.jsx';
/** Prints one slip per page. Prices are left off because many parcels are gifts. */
export function printSlips(orders, business = {}) {
  const box = document.createElement('div'); box.className = 'bx-print'; document.body.append(box); const root = createRoot(box);
  flushSync(() => root.render(orders.map(o => <section className="bx-slip" key={o.id}><h1>{business.name || 'Packing slip'}</h1>{business.address && <div className="pre">{business.address}</div>}
    <div className="cols"><div><strong>Ship to</strong><div className="pre">{o.ship_to || o.buyer || 'See shipping label'}</div></div><div><div>Order {o.external_id}</div><div>{marketName(o.marketplace)}</div><div>Sold {fmtDate(o.sold_at)}</div></div></div>
    <table><thead><tr><th>Item</th><th>SKU</th><th>Where it’s stored</th><th>Qty</th></tr></thead><tbody>{o.lines.map(l => <tr key={l.id}><td>{l.item_title || l.title}{(l.size || l.color) && <div>{[l.size && `Size ${l.size}`, l.color].filter(Boolean).join(', ')}</div>}</td><td>{l.sku || l.internal_id}</td><td>{l.location}</td><td>{l.quantity}</td></tr>)}</tbody></table>
    {business.packingNote && <p>{business.packingNote}</p>}</section>)));
  document.body.classList.add('bx-printing'); const end = () => { document.body.classList.remove('bx-printing'); root.unmount(); box.remove(); removeEventListener('afterprint', end); }; addEventListener('afterprint', end); setTimeout(() => print(), 60);
}
