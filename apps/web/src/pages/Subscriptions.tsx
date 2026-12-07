import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { StatusBadge } from "../components/Badge";
import { PageHeader, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatDate, maybeCents } from "../lib/format";

const STATUSES = [
  { value: "", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "past_due", label: "Past due" },
  { value: "canceled", label: "Canceled" },
];

export function SubscriptionsPage() {
  useDocumentTitle("Subscriptions");
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const subs = useQuery({ queryKey: ["subscriptions", status], queryFn: () => api.subscriptions(status || null) });

  return (
    <section className="page">
      <PageHeader title="Subscriptions">
        <label className="select">
          <span className="sr-only">Filter by status</span>
          <select value={status} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {})}>
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </PageHeader>
      {subs.isPending ? (
        <Loading />
      ) : subs.isError ? (
        <ErrorState error={subs.error} onRetry={() => void subs.refetch()} />
      ) : subs.data.items.length === 0 ? (
        <Empty>No subscriptions{status ? ` with status “${status.replace(/_/g, " ")}”` : ""}.</Empty>
      ) : (
        <table className="table">
          <caption className="sr-only">Web-font subscriptions</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">Customer</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">
                Price / yr
              </th>
              <th scope="col">Period ends</th>
              <th scope="col">Order</th>
            </tr>
          </thead>
          <tbody>
            {subs.data.items.map((s) => (
              <tr key={s.id}>
                <th scope="row">{s.product}</th>
                <td>
                  {s.customer ? (
                    <Link to={`/customers/${encodeURIComponent(s.customer.id)}`}>{s.customer.name}</Link>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>
                  <span className="flags">
                    <StatusBadge status={s.status} />
                    {s.cancelAtPeriodEnd && s.status !== "canceled" ? (
                      <StatusBadge status="cancels at period end" />
                    ) : null}
                  </span>
                </td>
                <td className="num">{maybeCents(s.priceCents)}</td>
                <td className="nowrap">{formatDate(s.currentPeriodEnd)}</td>
                <td>{s.orderNumber ? <Link to={`/orders/${s.orderNumber}`}>#{s.orderNumber}</Link> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
