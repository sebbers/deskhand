import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { PageHeader, SearchBox, useDebounced, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatCents, formatDate, formatInt } from "../lib/format";

export function CustomersPage() {
  useDocumentTitle("Customers");
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const debounced = useDebounced(q.trim());

  const customers = useInfiniteQuery({
    queryKey: ["customers", { q: debounced }],
    queryFn: ({ pageParam }) => api.customers(debounced, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = customers.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className="page">
      <PageHeader title="Customers">
        <SearchBox
          label="Search customers by name or email"
          placeholder="Name or email"
          value={q}
          onChange={(v) => setParams(v ? { q: v } : {}, { replace: true })}
        />
      </PageHeader>
      {customers.isPending ? (
        <Loading />
      ) : customers.isError ? (
        <ErrorState error={customers.error} onRetry={() => void customers.refetch()} />
      ) : items.length === 0 ? (
        <Empty>{debounced ? `No customers match “${debounced}”.` : "No customers yet."}</Empty>
      ) : (
        <>
          <table className="table">
            <caption className="sr-only">Customers</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col" className="num">
                  Orders
                </th>
                <th scope="col" className="num">
                  Total spent
                </th>
                <th scope="col">Customer since</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id}>
                  <th scope="row">
                    <Link to={`/customers/${encodeURIComponent(c.id)}`}>{c.name}</Link>
                  </th>
                  <td className="mono-ish">{c.email}</td>
                  <td className="num">{formatInt(c.orderCount)}</td>
                  <td className="num">{formatCents(c.totalSpentCents)}</td>
                  <td className="nowrap">{formatDate(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {customers.hasNextPage ? (
            <div className="load-more">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void customers.fetchNextPage()}
                disabled={customers.isFetchingNextPage}
              >
                {customers.isFetchingNextPage ? "Loading…" : "Load more"}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
