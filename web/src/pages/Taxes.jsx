import React, { useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api, apiUrl, useApi, useApp, useBusy, Page, Button, Card, Row, Sheet,
  Select, Input, Field, MoneyInput, ErrorState, Skeleton, money, go, fmtDate } from '../ui.jsx';
import '../styles-b.css';

export default function Taxes() {
  return <Page title="Taxes" actions={<Button onClick={() => go('/expenses')}>Expenses</Button>}>
    <TaxReport />
  </Page>;
}

function ReviewList({ title, entries, render }) {
  const [limit, setLimit] = useState(5);
  if (!entries.length) return null;
  return <details className="tax-check">
    <summary>{title} ({entries.length})</summary>
    {entries.slice(0, limit).map(render)}
    {entries.length > limit && <Button size="s" onClick={() => setLimit(limit + 15)}>Show more</Button>}
  </details>;
}

function Correction({ entry, close }) {
  const [fees, setFees] = useState({ marketplace_fee: entry.marketplace_fee, processing_fee: entry.processing_fee });
  const [value, setValue] = useState(entry.kind === 'refund' ? entry.date : null);
  const [busy, run] = useBusy();
  const date = entry.kind === 'refund', fee = entry.kind === 'fee';
  const receipt = entry.kind === 'receipt';
  const title = receipt ? 'Attach receipt' : fee ? 'Check fees' : date ? 'Check refund date' : 'Confirm item cost';
  const incomplete = fee ? Object.values(fees).some(v => v == null || v < 0) : value == null || value === '';
  const save = () => run(async () => {
    if (receipt) {
      await api(`/expenses/${entry.id}/receipt`, { raw: value, query: { name: value.name, missing: '1' } });
    } else if (fee) {
      await api(`/orders/${entry.id}`, { method: 'PATCH', body: { ...fees, confirm_estimate: true } });
    } else {
      const body = date ? { date: value } : { unit_cost: value };
      await api(`/expenses/tax/${entry.kind}/${entry.id}`, { body });
    }
    close();
  }, 'Saved');
  return <Sheet open onClose={close} title={title}
    footer={<><Button onClick={close}>Cancel</Button><Button kind="primary" busy={busy} disabled={incomplete} onClick={save}>Save</Button></>}>
    <div className="stack">
      <strong>{entry.label}</strong>
      {receipt ? <Field label="Receipt" hint={fmtDate(entry.date) + ' · ' + money(entry.amount)}>
        <input type="file" accept="image/*,application/pdf" onChange={e => setValue(e.target.files[0] || null)} />
      </Field> : fee ? <>
        <p className="muted">Check both amounts against the order statement before saving.</p>
        <Field label="Marketplace fee"><MoneyInput value={fees.marketplace_fee} onChange={v => setFees({ ...fees, marketplace_fee: v })} /></Field>
        <Field label="Payment fee"><MoneyInput value={fees.processing_fee} onChange={v => setFees({ ...fees, processing_fee: v })} /></Field>
        <Button onClick={() => go('/orders/' + entry.id)}>Open order</Button>
      </> : date ? <Field label="Refund date" hint={`Current source is the ${entry.source.toLowerCase()}. Check your marketplace statement.`}>
        <Input type="date" value={value} onChange={setValue} />
      </Field> : <Field label="Cost per item" hint="This updates the sold item on this order. Enter 0 if it was free.">
        <MoneyInput data-autofocus value={value} onChange={setValue} />
      </Field>}
    </div>
  </Sheet>;
}

export function TaxReport() {
  const { seller, practice } = useApp();
  const current = new Date().getFullYear();
  const [year, setYear] = useState(String(current));
  const [entry, setEntry] = useState(null);
  const report = useApi('/expenses/tax', { year }, ['orders', 'items', 'expenses']);
  const t = report.data;
  const years = Array.from({ length: Math.max(5, current - (t?.first_year ?? current) + 1) }, (_, i) => String(current - i));
  const line = (title, value, style) => <React.Fragment key={title}>
    <dt className={style}>{title}</dt><dd className={style}>{money(value === 0 ? 0 : value)}</dd>
  </React.Fragment>;
  const close = () => { setEntry(null); report.reload(); };
  const review = t?.review;
  const checks = review && Object.values(review).some(list => list.length);
  return <div className="stack tax-report">
    <div className="inline noprint">
      <Select aria-label="Tax year" value={year} onChange={setYear} options={years} style={{ width: 'auto' }} />
      <Button kind="primary" icon={Download} href={apiUrl(seller ? '/expenses/tax/summary.csv' : '/export/tax.zip', { year })}>
        {seller ? 'Save summary' : 'Download tax folder'}
      </Button>
      {!seller && <Button href={apiUrl('/expenses/tax/summary.csv', { year })}>Summary CSV</Button>}
      <Button icon={Printer} onClick={() => window.print()}>Print</Button>
    </div>
    {report.error ? <ErrorState error={report.error} retry={report.reload} /> : !t || t.year !== +year ? <Skeleton rows={4} /> : <>
      <Card title={`${practice ? 'Practice · ' : ''}${year} summary`} pad={false}>
        <div className="bx-stats">
          <div><div className="l">Gross receipts</div><div className="v">{money(t.gross_receipts)}</div></div>
          <div><div className="l">Refunds</div><div className="v">{money(t.refunds)}</div></div>
          <div><div className="l">Estimated profit</div><div className="v">{money(t.estimated_profit)}</div></div>
        </div>
        <p className="muted small pad noprint">{seller
          ? 'Your summary updates as you work. An admin can download the full folder with receipts.'
          : 'The ZIP includes this summary, payments, item costs, refunds, payouts, inventory, expenses and attached receipts.'}</p>
      </Card>
      {checks && <Card title="Records to check" className="noprint">
        <ReviewList title="Missing item costs" entries={review.missing} render={x =>
          <Row key={x.id} title={x.label} sub={`Order #${x.order_id} · ${x.quantity} sold`} right="Add cost" onClick={() => setEntry({ ...x, kind: 'cost' })} />} />
        <ReviewList title="Estimated fees" entries={review.estimated} render={x =>
          <Row key={x.id} title={x.label} sub={money(x.marketplace_fee + x.processing_fee)} right="Check fees" onClick={() => setEntry({ ...x, kind: 'fee' })} />} />
        <ReviewList title="Refund dates" entries={review.dateReview} render={x =>
          <Row key={x.id} title={x.label} sub={`${fmtDate(x.date)} · ${money(x.amount)}`} right="Check" onClick={() => setEntry({ ...x, kind: 'refund' })} />} />
        <ReviewList title="Missing receipts" entries={review.noReceipt} render={x =>
          <Row key={x.id} title={x.label} sub={`${fmtDate(x.date)} · ${money(x.amount)}`} right="Attach" onClick={() => setEntry({ ...x, kind: 'receipt' })} />} />
      </Card>}
      <div className="bx-two">
        <Card title="Income and costs">
          <dl className="bx-kv">
            {line('Net receipts', t.net_receipts)}
            {line('Cost of items sold', -t.cogs)}
            {line('Gross profit', t.gross_profit, 'sum')}
            {line('Marketplace and payment fees', -t.marketplace_fees)}
            {line('Postage on orders', -t.shipping_cost)}
            {line('Other order costs', -t.other_order_costs)}
            {line('Additional expenses', -t.expenses_counted)}
            {line('Estimated profit', t.estimated_profit, 'sum')}
          </dl>
          {t.expenses_not_counted > 0 && <p className="muted small">Excluded {money(t.expenses_not_counted)} in inventory purchases and overlapping fees or postage.</p>}
        </Card>
        <div className="stack">
          <Card title="Logged expenses">
            {t.expenses.length ? <dl className="bx-kv">{t.expenses.map(e => line(e.label, e.amount))}</dl> : <p className="muted">No expenses logged for {year}.</p>}
          </Card>
          <Card title="Supporting records"><dl className="bx-kv">
            {line('Sales tax recorded', t.sales_tax_collected)}
            {line('Inventory purchases on file', t.inventory_bought)}
            {t.opening_inventory != null && line('Starting inventory at cost', t.opening_inventory)}
            {+year === current ? line('Inventory today at cost', t.inventory_on_hand_now)
              : t.closing_inventory != null && line('Year-end inventory at cost', t.closing_inventory)}
            <dt>Business miles</dt><dd>{t.miles.toLocaleString()}</dd>
          </dl></Card>
        </div>
      </div>
      {!!t.marketplaces.length && <Card title="By marketplace">
        <div className="tax-mobile-markets">{t.marketplaces.map(m =>
          <div key={m.marketplace}>
            <h3>{m.name}</h3>
            <dl className="bx-kv">
              <dt>Payments</dt><dd>{m.orders}</dd>
              {line('Gross receipts', m.gross_receipts)}
              {line('Refunds', m.refunds)}
              {line('Fees', m.fees)}
            </dl>
          </div>)}</div>
        <div className="bx-table-wrap"><table className="bx-table">
          <thead><tr><th>Marketplace</th><th className="n">Payments</th><th className="n">Gross receipts</th><th className="n">Refunds</th><th className="n">Fees</th></tr></thead>
          <tbody>{t.marketplaces.map(m => <tr key={m.marketplace}><td>{m.name}</td><td className="n">{m.orders}</td><td className="n">{money(m.gross_receipts)}</td><td className="n">{money(m.refunds)}</td><td className="n">{money(m.fees)}</td></tr>)}</tbody>
        </table></div>
      </Card>}
      <p className="small muted">{t.note} {checks && <span className="tax-print-checks">Estimated fees ({t.estimated_fee_orders}) · Missing costs ({t.missing_cost}) · Refund dates to check ({review.dateReview.length}) · Missing receipts ({t.missing_receipts})</span>}</p>
      {entry && <Correction entry={entry} close={close} />}
    </>}
  </div>;
}
