import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { Badge, DuplicateChargeBadge } from "../components/Badge";
import { PageHeader, SearchBox, useDebounced, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatCents, formatDate } from "../lib/format";

export function OrdersPage() {
  useDocumentTitle("Orders");
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const customerId = params.get("customerId");
  const debounced = useDebounced(q.trim());

  const orders = useInfiniteQuery({
    queryKey: ["orders", { q: debounced, customerId }],
    queryFn: ({ pageParam }) => api.orders({ q: debounced, customerId, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const items = orders.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className="page">
      <PageHeader title="Orders">
        <SearchBox
          label="Search orders by number, customer name or email"
          placeholder="Order number, name or email"
          value={q}
          onChange={(v) => {
            const next = new URLSearchParams(params);
            if (v) next.set("q", v);
            else next.delete("q");
            setParams(next, { replace: true });
          }}
        />
      </PageHeader>
      {customerId ? (
        <p className="filter-note">
          Showing one customer's orders. <Link to="/orders">Show all</Link>
        </p>
      ) : null}

      {orders.isPending ? (
        <Loading />
      ) : orders.isError ? (
        <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />
      ) : items.length === 0 ? (
        <Empty>{debounced ? `No orders match “${debounced}”.` : "No orders yet."}</Empty>
      ) : (
        <>
          <table className="table">
            <caption className="sr-only">Orders, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Customer</th>
                <th scope="col">Date</th>
                <th scope="col" className="num">
                  Total
                </th>
                <th scope="col" className="num">
                  Refunded
                </th>
                <th scope="col">Flags</th>
              </tr>
            </thead>
            <tbody>
              {items.map((o) => (
                <tr key={o.id}>
                  <th scope="row">
                    <Link to={`/orders/${o.number}`}>#{o.number}</Link>
                  </th>
                  <td>
                    <Link to={`/customers/${encodeURIComponent(o.customer.id)}`}>{o.customer.name}</Link>
                  </td>
                  <td className="nowrap">{formatDate(o.createdAt)}</td>
                  <td className="num">{formatCents(o.totalCents)}</td>
                  <td className="num">
                    {o.refundedCents > 0 ? formatCents(o.refundedCents) : <span className="muted">—</span>}
                  </td>
                  <td>
                    <span className="flags">
                      <DuplicateChargeBadge
                        charged={o.flags.duplicateCharge}
                        refunded={o.flags.duplicateChargeRefunded}
                      />
                      {!o.flags.withinRefundWindow ? (
                        <Badge tone="neutral" title="Placed more than 30 days ago">
                          Outside refund window
                        </Badge>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {orders.hasNextPage ? (
            <div className="load-more">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void orders.fetchNextPage()}
                disabled={orders.isFetchingNextPage}
              >
                {orders.isFetchingNextPage ? "Loading…" : "Load more"}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
