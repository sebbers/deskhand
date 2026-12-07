import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { StatusBadge } from "../components/Badge";
import { CustomerText } from "../components/CustomerText";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatCents, formatDate, formatDateTime, formatInt } from "../lib/format";
import { SeatMeter } from "./OrderDetail";

export function CustomerDetailPage() {
  const { id = "" } = useParams();
  const customer = useQuery({ queryKey: ["customer", id], queryFn: () => api.customer(id) });
  useDocumentTitle(customer.data?.name ?? "Customer");

  if (customer.isPending) return <Loading />;
  if (customer.isError)
    return (
      <section className="page">
        <PageHeader title="Customer" kicker={<Link to="/customers">Customers</Link>} />
        <ErrorState error={customer.error} onRetry={() => void customer.refetch()} />
      </section>
    );
  const c = customer.data;

  return (
    <section className="page">
      <PageHeader title={c.name} kicker={<Link to="/customers">Customers</Link>} />
      <dl className="facts">
        <div>
          <dt>Email</dt>
          <dd>{c.email}</dd>
        </div>
        <div>
          <dt>Customer since</dt>
          <dd>{formatDate(c.customerSince)}</dd>
        </div>
        <div>
          <dt>Orders</dt>
          <dd>
            {formatInt(c.orders.count)} · {formatCents(c.orders.totalSpentCents)}
          </dd>
        </div>
        <div>
          <dt>Store credit</dt>
          <dd className="num-lg">{formatCents(c.creditBalanceCents)}</dd>
        </div>
      </dl>

      <Section title="Recent orders" count={c.orders.count}>
        {c.orders.recent.length === 0 ? (
          <Empty>No orders.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Products</th>
                <th scope="col" className="num">
                  Total
                </th>
                <th scope="col" className="num">
                  Refunded
                </th>
              </tr>
            </thead>
            <tbody>
              {c.orders.recent.map((o) => (
                <tr key={o.number}>
                  <th scope="row">
                    <Link to={`/orders/${o.number}`}>#{o.number}</Link>
                  </th>
                  <td className="nowrap">{formatDate(o.createdAt)}</td>
                  <td className="wrap">{o.products}</td>
                  <td className="num">{formatCents(o.totalCents)}</td>
                  <td className="num">
                    {o.refundedCents > 0 ? formatCents(o.refundedCents) : <span className="muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {c.orders.truncated ? (
          <p className="more-link">
            <Link to={`/orders?customerId=${encodeURIComponent(c.id)}`}>All {c.orders.count} orders</Link>
          </p>
        ) : null}
      </Section>

      <Section title="Licenses" count={c.licenses.length}>
        {c.licenses.length === 0 ? (
          <Empty>No desktop licenses.</Empty>
        ) : (
          <ul className="cards">
            {c.licenses.map((l) => (
              <li key={l.id} className="card">
                <p className="card-title">
                  <Link to={`/licenses/${encodeURIComponent(l.key)}`}>
                    <code>{l.key}</code>
                  </Link>
                  <StatusBadge status={l.status} />
                </p>
                <p className="muted">
                  {l.product}
                  {l.orderNumber ? (
                    <>
                      {" · "}
                      <Link to={`/orders/${l.orderNumber}`}>#{l.orderNumber}</Link>
                    </>
                  ) : null}
                </p>
                <SeatMeter used={l.seatsUsed} total={l.seats} />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Subscriptions" count={c.subscriptions.length}>
        {c.subscriptions.length === 0 ? (
          <Empty>No web-font subscriptions.</Empty>
        ) : (
          <ul className="cards">
            {c.subscriptions.map((s) => (
              <li key={s.id} className="card">
                <p className="card-title">
                  {s.product} <StatusBadge status={s.status} />
                </p>
                <p className="muted">
                  {typeof s.priceCents === "number" ? `${formatCents(s.priceCents)}/yr · ` : ""}
                  {s.status === "canceled" ? "Ended" : s.cancelAtPeriodEnd ? "Ends" : "Renews"}{" "}
                  {formatDate(s.currentPeriodEnd)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Support messages" count={c.supportMessages.length}>
        {c.supportMessages.length === 0 ? (
          <Empty>No support messages.</Empty>
        ) : (
          <ul className="messages">
            {c.supportMessages.map((m) => (
              <li key={m.id}>
                <p className="message-meta">
                  <strong className="message-subject">
                    <Link to={`/support/${encodeURIComponent(m.id)}`}>{m.subject}</Link>
                  </strong>
                  <span className="muted">
                    {m.status ? (
                      <>
                        <StatusBadge status={m.status} />{" "}
                      </>
                    ) : null}
                    {formatDateTime(m.receivedAt)}
                  </span>
                </p>
                <CustomerText text={m.body} label="Message from the customer" />
              </li>
            ))}
          </ul>
        )}
      </Section>

      {c.credits.length > 0 ? (
        <Section title="Credits" count={c.credits.length}>
          <ul className="notes">
            {c.credits.map((cr, i) => (
              <li key={i}>
                <p className="note-body">
                  <strong>{formatCents(cr.amountCents)}</strong> · {cr.reason}
                </p>
                <p className="muted">{formatDateTime(cr.createdAt)}</p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Staff notes" count={c.notes.length}>
        {c.notes.length === 0 ? (
          <Empty>No notes.</Empty>
        ) : (
          <ul className="notes">
            {c.notes.map((n, i) => (
              <li key={i}>
                <p className="note-body">{n.body}</p>
                <p className="muted">
                  {n.author}
                  {n.orderNumber ? (
                    <>
                      {" · "}
                      <Link to={`/orders/${n.orderNumber}`}>#{n.orderNumber}</Link>
                    </>
                  ) : null}{" "}
                  · {formatDateTime(n.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </section>
  );
}
