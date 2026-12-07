import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { StatusBadge } from "../components/Badge";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { SeatMeter } from "./OrderDetail";

export function LicenseDetailPage() {
  const { idOrKey = "" } = useParams();
  const license = useQuery({ queryKey: ["license", idOrKey], queryFn: () => api.license(idOrKey) });
  // Reached by id or by key: the title shows the key once it is known, never a uuid.
  useDocumentTitle(license.data ? `License ${license.data.key}` : "License");

  if (license.isPending) return <Loading />;
  if (license.isError)
    return (
      <section className="page">
        <PageHeader title="License" />
        <ErrorState error={license.error} onRetry={() => void license.refetch()} />
      </section>
    );
  const l = license.data;

  return (
    <section className="page">
      <PageHeader title={<code className="license-key">{l.key}</code>} kicker={`${l.product} license`}>
        <StatusBadge status={l.status} />
      </PageHeader>
      <dl className="facts">
        <div>
          <dt>Customer</dt>
          <dd>
            <Link to={`/customers/${encodeURIComponent(l.customer.id)}`}>{l.customer.name}</Link>
            <span className="muted block">{l.customer.email}</span>
          </dd>
        </div>
        <div>
          <dt>Order</dt>
          <dd>
            <Link to={`/orders/${l.orderNumber}`}>#{l.orderNumber}</Link>
          </dd>
        </div>
        <div>
          <dt>Seats</dt>
          <dd>
            <SeatMeter used={l.seatsUsed} total={l.seats} />
          </dd>
        </div>
        {l.revokedAt ? (
          <div>
            <dt>Revoked</dt>
            <dd>{formatDateTime(l.revokedAt)}</dd>
          </div>
        ) : null}
      </dl>

      <Section title="Active activations" count={l.seatsUsed}>
        {l.activeActivations.length === 0 ? (
          <Empty>No active activations.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Machine</th>
                <th scope="col">Activated</th>
              </tr>
            </thead>
            <tbody>
              {l.activeActivations.map((a) => (
                <tr key={a.id}>
                  {/* Machine names come from the customer's computer (D6): plain text. */}
                  <th scope="row">{a.machine}</th>
                  <td className="wrap-date">{formatDateTime(a.activatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {l.activeActivationsTruncated ? <p className="muted">Showing the first 20.</p> : null}
        {l.deactivatedCount > 0 ? (
          <p className="muted">
            {l.deactivatedCount} earlier {l.deactivatedCount === 1 ? "activation was" : "activations were"} deactivated.
          </p>
        ) : null}
      </Section>
    </section>
  );
}
