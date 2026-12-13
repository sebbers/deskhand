/**
 * Storefront preview: the pricing page a customer would see, rendered in the variant the
 * pricing-page experiment assigns to this visitor (D19). Loading the page records the visitor's
 * first exposure; buying places a real order in this store with a simulated payment, which is the
 * experiment's conversion. "New visitor" starts over with a fresh visitor id, so staff can see the
 * other variant. The visitor id lives in this browser only.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Badge } from "../components/Badge";
import { PageHeader, useDocumentTitle } from "../components/Page";
import { ErrorState, Loading } from "../components/States";
import { api, errorMessage } from "../lib/api";
import { formatCents } from "../lib/format";
import type { CheckoutResult, StorefrontProduct } from "../lib/types";

export const PRICING_EXPERIMENT = "pricing-page-layout";
const VISITOR_KEY = "deskhand.storefront.visitor";

function newVisitorId(): string {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `v-${id.replace(/-/g, "").slice(0, 16)}`;
}

/** The visitor id, kept in localStorage when it is available; otherwise for this page view only. */
function useVisitorId(): [string, () => void] {
  const [id, setId] = useState(() => {
    try {
      const saved = localStorage.getItem(VISITOR_KEY);
      if (saved && /^[A-Za-z0-9_-]{1,100}$/.test(saved)) return saved;
    } catch {
      // storage blocked: fall through to a fresh id
    }
    const fresh = newVisitorId();
    try {
      localStorage.setItem(VISITOR_KEY, fresh);
    } catch {
      // not kept; fine for a preview
    }
    return fresh;
  });
  const renew = () => {
    const fresh = newVisitorId();
    try {
      localStorage.setItem(VISITOR_KEY, fresh);
    } catch {
      // not kept
    }
    setId(fresh);
  };
  return [id, renew];
}

const kindLabel = (p: StorefrontProduct) => (p.kind === "desktop_license" ? "Desktop license" : "Web fonts, yearly");
const seatsLabel = (p: StorefrontProduct) =>
  p.kind === "desktop_license" ? `${p.seats} seat${p.seats === 1 ? "" : "s"}` : "—";
/** The comparison table's highlighted product: the family license with the most seats. */
const teamPick = (products: StorefrontProduct[]) =>
  products.filter((p) => p.kind === "desktop_license").sort((a, b) => b.seats - a.seats)[0]?.sku ?? null;

function Cards({ products, onBuy }: { products: StorefrontProduct[]; onBuy: (p: StorefrontProduct) => void }) {
  return (
    <ul className="xp-cards" aria-label="Fonts">
      {products.map((p) => (
        <li key={p.sku} className="xp-card">
          <p className="xp-card-kind">{kindLabel(p)}</p>
          <h3>{p.name}</h3>
          <p className="xp-card-price">{formatCents(p.priceCents)}</p>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            onClick={() => onBuy(p)}
            aria-label={`Buy ${p.name}`}
          >
            Buy
          </button>
        </li>
      ))}
    </ul>
  );
}

function Comparison({ products, onBuy }: { products: StorefrontProduct[]; onBuy: (p: StorefrontProduct) => void }) {
  const pick = teamPick(products);
  return (
    <table className="table">
      <caption className="sr-only">Compare fonts and licenses</caption>
      <thead>
        <tr>
          <th scope="col">Font</th>
          <th scope="col">License</th>
          <th scope="col">Seats</th>
          <th scope="col" className="num">
            Price
          </th>
          <th scope="col">
            <span className="sr-only">Buy</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {products.map((p) => (
          <tr key={p.sku} className={p.sku === pick ? "xp-pick" : undefined}>
            <th scope="row">
              {p.name} {p.sku === pick ? <Badge tone="accent">Pick for teams</Badge> : null}
            </th>
            <td>{kindLabel(p)}</td>
            <td>{seatsLabel(p)}</td>
            <td className="num">{formatCents(p.priceCents)}</td>
            <td>
              <button
                type="button"
                className={`btn btn-small ${p.sku === pick ? "btn-primary" : "btn-secondary"}`}
                onClick={() => onBuy(p)}
                aria-label={`Buy ${p.name}`}
              >
                Buy
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Checkout({
  product,
  visitorId,
  onDone,
  onCancel,
}: {
  product: StorefrontProduct;
  visitorId: string;
  onDone: (r: CheckoutResult) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("Sample Buyer");
  const [email, setEmail] = useState(`${visitorId}@example.com`);
  // One key per checkout form: a double submit or a retry places the order once (D3).
  const [key] = useState(() => newVisitorId());
  const qc = useQueryClient();
  const buy = useMutation({
    mutationFn: () =>
      api.checkout({
        unitId: visitorId,
        sku: product.sku,
        customerName: name,
        customerEmail: email,
        idempotencyKey: key,
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["experiments"] });
      void qc.invalidateQueries({ queryKey: ["orders"] });
      onDone(r);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    buy.mutate();
  };
  return (
    <form className="xp-checkout" onSubmit={submit} aria-label="Checkout">
      <h2>
        Checkout: {product.name}, {formatCents(product.priceCents)}
      </h2>
      <p className="muted small">Payment is simulated: no card is charged. The order appears under Orders.</p>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
      </label>
      <label>
        Email
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} required />
      </label>
      {buy.isError ? <p className="form-error">{errorMessage(buy.error)}</p> : null}
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={buy.isPending}>
          {buy.isPending ? "Placing order…" : "Place order"}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={buy.isPending}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function StorefrontPage() {
  useDocumentTitle("Storefront");
  const [visitorId, renewVisitor] = useVisitorId();
  const visit = useQuery({
    queryKey: ["storefront", visitorId],
    queryFn: () => api.storefrontVisit(visitorId),
    staleTime: Infinity,
  });
  const [buying, setBuying] = useState<StorefrontProduct | null>(null);
  const [done, setDone] = useState<CheckoutResult | null>(null);

  const a = visit.data?.assignments[PRICING_EXPERIMENT];
  const variant = a?.variant ?? "cards";
  const startOver = () => {
    setBuying(null);
    setDone(null);
    renewVisitor();
  };

  return (
    <section className="page">
      <PageHeader title="Storefront" kicker="Preview: what a customer sees">
        <button type="button" className="btn btn-secondary btn-small" onClick={startOver}>
          New visitor
        </button>
      </PageHeader>
      <p className="page-lead">
        The pricing page runs an experiment. Each visitor is assigned a layout from their visitor id; buying something
        places a real order in this store (with a simulated payment) and counts as a conversion. Results are on{" "}
        <Link to="/experiments">Experiments</Link>.
      </p>
      {visit.isPending ? (
        <Loading />
      ) : visit.isError ? (
        <ErrorState error={visit.error} onRetry={() => void visit.refetch()} />
      ) : (
        <>
          <p className="xp-assignment" role="status">
            Visitor <code>{visitorId}</code>{" "}
            {a
              ? a.inExperiment
                ? `sees “${variant === "cards" ? "Font cards" : "Comparison table"}” (${PRICING_EXPERIMENT}).`
                : a.reason === "stopped"
                  ? "sees the control: the experiment is stopped."
                  : "sees the control and isn't part of the experiment (outside its traffic share)."
              : "sees the default page: no experiment runs here."}
          </p>
          {done ? (
            <div className="xp-done" role="status">
              <h2>Order #{done.orderNumber} placed</h2>
              <p>
                {formatCents(done.totalCents)}
                {done.licenseKey ? (
                  <>
                    {" "}
                    · license <code className="license-key">{done.licenseKey}</code>
                  </>
                ) : null}{" "}
                · <Link to={`/orders/${done.orderNumber}`}>Open the order</Link>
              </p>
              <p className="muted small">
                {done.countedIn.length
                  ? `Counted as a conversion in ${done.countedIn.join(", ")}.`
                  : "Not counted as a conversion: this visitor had already converted, wasn't in the experiment, or it's stopped. Each visitor counts once."}
              </p>
              <button type="button" className="btn btn-secondary btn-small" onClick={() => setDone(null)}>
                Back to the pricing page
              </button>
            </div>
          ) : buying ? (
            <Checkout product={buying} visitorId={visitorId} onDone={setDone} onCancel={() => setBuying(null)} />
          ) : (
            <div className={`xp-storefront xp-variant-${variant}`}>
              <h2 className="xp-store-title">Fieldmark Type fonts</h2>
              {variant === "comparison" ? (
                <Comparison products={visit.data.products} onBuy={setBuying} />
              ) : (
                <Cards products={visit.data.products} onBuy={setBuying} />
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
