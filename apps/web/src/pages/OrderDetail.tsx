import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { Badge, DuplicateChargeBadge, StatusBadge } from "../components/Badge";
import { CustomerText } from "../components/CustomerText";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatCents, formatDate, formatDateTime } from "../lib/format";

export function OrderDetailPage() {
  const { number = "" } = useParams();
  const order = useQuery({ queryKey: ["order", number], queryFn: () => api.order(number) });
  // The route takes a number or an id; the title always shows the number once it is known.
  const label = order.data ? `#${order.data.number}` : /^\d+$/.test(number) ? `#${number}` : "";
  useDocumentTitle(`Order ${label}`.trim());

  if (order.isPending) return <Loading />;
  if (order.isError)
    return (
      <section className="page">
        <PageHeader title={`Order ${label}`.trim()} kicker={<Link to="/orders">Orders</Link>} />
        <ErrorState error={order.error} onRetry={() => void order.refetch()} />
      </section>
    );

  const o = order.data;
  const money = (c: number) => formatCents(c, o.currency || "USD");

  return (
    <section className="page">
      <PageHeader title={`Order #${o.number}`} kicker={<Link to="/orders">Orders</Link>}>
        <span className="flags">
          <DuplicateChargeBadge charged={o.duplicateCharge} refunded={o.duplicateChargeRefunded} />
          {o.withinRefundWindow === false ? <Badge tone="neutral">Outside refund window</Badge> : null}
          {o.refundedTotalCents > 0 ? (
            <Badge tone="info">
              {o.refundableTotalCents === 0 ? "Fully refunded" : `${money(o.refundedTotalCents)} refunded`}
            </Badge>
          ) : null}
        </span>
      </PageHeader>

      <dl className="facts">
        <div>
          <dt>Customer</dt>
          <dd>
            <Link to={`/customers/${encodeURIComponent(o.customer.id)}`}>{o.customer.name}</Link>
            <span className="muted block">{o.customer.email}</span>
          </dd>
        </div>
        <div>
          <dt>Placed</dt>
          <dd>
            {formatDateTime(o.createdAt)}
            {typeof o.daysSinceOrder === "number" ? (
              <span className="muted block">
                {o.daysSinceOrder} {o.daysSinceOrder === 1 ? "day" : "days"} ago
              </span>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd className="num-lg">{money(o.totalCents)}</dd>
        </div>
        <div>
          <dt>Paid · refunded · refundable</dt>
          <dd>
            {money(o.paidTotalCents)} · {money(o.refundedTotalCents)} · <strong>{money(o.refundableTotalCents)}</strong>
          </dd>
        </div>
      </dl>

      {o.customerNote ? (
        <Section title="Checkout note">
          <CustomerText text={o.customerNote} label="Written by the customer at checkout" />
        </Section>
      ) : null}

      <Section title="Items" count={o.items.length}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">SKU</th>
              <th scope="col" className="num">
                Qty
              </th>
              <th scope="col" className="num">
                Seats
              </th>
              <th scope="col" className="num">
                Unit
              </th>
              <th scope="col" className="num">
                Line total
              </th>
            </tr>
          </thead>
          <tbody>
            {o.items.map((i) => (
              <tr key={i.sku}>
                <th scope="row">{i.product}</th>
                <td>
                  <code>{i.sku}</code>
                </td>
                <td className="num">{i.quantity}</td>
                <td className="num">{i.seats ?? "—"}</td>
                <td className="num">{money(i.unitPriceCents)}</td>
                <td className="num">{money(i.lineTotalCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Payments" count={o.payments.length}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Captured</th>
              <th scope="col">Method</th>
              <th scope="col" className="num">
                Amount
              </th>
              <th scope="col" className="num">
                Refunded
              </th>
              <th scope="col" className="num">
                Refundable
              </th>
              <th scope="col">Flags</th>
            </tr>
          </thead>
          <tbody>
            {o.payments.map((p) => (
              <tr key={p.id}>
                <th scope="row" className="wrap-date">
                  {formatDateTime(p.capturedAt)}
                </th>
                <td className="nowrap">{p.method}</td>
                <td className="num">{money(p.amountCents)}</td>
                <td className="num">
                  {p.refundedCents > 0 ? money(p.refundedCents) : <span className="muted">—</span>}
                </td>
                <td className="num">{money(p.refundableCents)}</td>
                <td>
                  {p.duplicateOfEarlierPayment ? (
                    <Badge tone={o.duplicateChargeRefunded ? "neutral" : "danger"}>Duplicate of earlier payment</Badge>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Refunds" count={o.refunds.length}>
        {o.refunds.length === 0 ? (
          <Empty>No refunds on this order.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col" className="num">
                  Amount
                </th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {o.refunds.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className="wrap-date">
                    {formatDateTime(r.createdAt)}
                  </th>
                  <td className="num">{money(r.amountCents)}</td>
                  <td className="wrap">{r.reason ?? <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      {o.licenses.length > 0 ? (
        <Section title="Licenses" count={o.licenses.length}>
          <ul className="cards">
            {o.licenses.map((l) => (
              <li key={l.id} className="card">
                <p className="card-title">
                  <Link to={`/licenses/${encodeURIComponent(l.key)}`}>
                    <code>{l.key}</code>
                  </Link>
                  <StatusBadge status={l.status} />
                </p>
                <p className="muted">{l.product}</p>
                <SeatMeter used={l.seatsUsed} total={l.seats} />
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {o.subscriptions.length > 0 ? (
        <Section title="Subscriptions" count={o.subscriptions.length}>
          <ul className="cards">
            {o.subscriptions.map((s) => (
              <li key={s.id} className="card">
                <p className="card-title">
                  {s.product} <StatusBadge status={s.status} />
                </p>
                <p className="muted">
                  {s.cancelAtPeriodEnd ? "Ends" : "Renews"} {formatDate(s.currentPeriodEnd)}
                </p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Staff notes" count={o.staffNotes.length}>
        {o.staffNotes.length === 0 ? (
          <Empty>No notes.</Empty>
        ) : (
          <ul className="notes">
            {o.staffNotes.map((n, i) => (
              <li key={i}>
                <p className="note-body">{n.body}</p>
                <p className="muted">
                  {n.author} · {formatDateTime(n.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </section>
  );
}

export function SeatMeter({ used, total }: { used: number; total: number }) {
  const full = total > 0 && used >= total;
  return (
    <p className={`seats${full ? " seats-full" : ""}`}>
      <meter min={0} max={Math.max(total, 1)} value={used} aria-label="Seats in use" />
      <span>
        {used} of {total} {total === 1 ? "seat" : "seats"} in use
      </span>
    </p>
  );
}
