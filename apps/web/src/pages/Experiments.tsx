/**
 * Experiments readout (D19): per variant, visitors (exposures), orders (conversions), conversion
 * rate and revenue; each variant against the control with absolute and relative lift, a 95%
 * confidence interval and the p-value; and the sample-ratio check. Every number comes from the
 * server (packages/store/src/services/experiments.ts); this page only formats it. Staff can stop
 * an experiment (the kill switch) and change its traffic share here.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { Badge, type BadgeTone } from "../components/Badge";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api, errorMessage } from "../lib/api";
import { formatCents, formatDate, formatDecimal } from "../lib/format";
import type { ExperimentReadout, ExperimentVerdict, ProportionComparison } from "../lib/types";

const TRAFFIC = [0, 10, 25, 50, 75, 100];

/** 0.0312 -> "3.12%" */
export const rate = (x: number | null) => (x === null ? "—" : `${formatDecimal(x * 100, 2)}%`);
/** A difference of proportions in percentage points, signed: 0.0105 -> "+1.05 pts". */
export const points = (x: number) => `${x >= 0 ? "+" : "−"}${formatDecimal(Math.abs(x * 100), 2)} pts`;
/** A relative change, signed: 0.34 -> "+34.0%". */
export const relative = (x: number) => `${x >= 0 ? "+" : "−"}${formatDecimal(Math.abs(x * 100), 1)}%`;
const count = (n: number) => n.toLocaleString("en-US");
const pValue = (p: number | null) => (p === null ? "—" : p < 0.0001 ? "< 0.0001" : formatDecimal(p, 4));

const VERDICT: Record<ExperimentVerdict, { label: string; tone: BadgeTone }> = {
  better: { label: "Better, significant", tone: "ok" },
  worse: { label: "Worse, significant", tone: "danger" },
  not_significant: { label: "Not significant yet", tone: "neutral" },
  not_enough_data: { label: "Not enough data yet", tone: "neutral" },
};

/** The 95% interval drawn against zero, on a scale that fits it. Decoration; the numbers are in the text. */
function IntervalBar({ stats }: { stats: ProportionComparison }) {
  const [lo, hi] = stats.absoluteCi;
  const span = Math.max(Math.abs(lo), Math.abs(hi), 1e-9) * 1.15;
  const pos = (x: number) => `${((x + span) / (2 * span)) * 100}%`;
  return (
    <div className="xp-interval" aria-hidden="true">
      <span className="xp-interval-zero" style={{ left: "50%" }} />
      <span
        className={`xp-interval-range${stats.significant ? (stats.absoluteLift > 0 ? " xp-up" : " xp-down") : ""}`}
        style={{ left: pos(lo), width: `calc(${pos(hi)} - ${pos(lo)})` }}
      />
      <span className="xp-interval-point" style={{ left: pos(stats.absoluteLift) }} />
    </div>
  );
}

function ExperimentCard({ r }: { r: ExperimentReadout }) {
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: (s: { status?: "running" | "stopped"; trafficPercent?: number }) =>
      api.setExperiment(r.experiment.key, s),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["experiments"] });
      void qc.invalidateQueries({ queryKey: ["storefront"] });
    },
  });
  const e = r.experiment;
  const control = r.variants[0]!;
  const running = e.status === "running";
  const headTone = r.srm?.mismatch
    ? "xp-headline-danger"
    : /significant at 95%/.test(r.headline)
      ? "xp-headline-ok"
      : "";

  return (
    <article className="xp-experiment" aria-labelledby={`xp-${e.key}`}>
      <header className="xp-experiment-head">
        <div>
          <h2 id={`xp-${e.key}`}>{e.name}</h2>
          <p className="muted small">
            <code>{e.key}</code> · on the <Link to="/storefront">pricing page</Link> · started {formatDate(e.startedAt)}
            {e.stoppedAt ? ` · stopped ${formatDate(e.stoppedAt)}` : ""}
          </p>
        </div>
        <Badge tone={running ? "ok" : "warn"}>{running ? "Running" : "Stopped"}</Badge>
      </header>
      {e.description ? <p className="xp-description">{e.description}</p> : null}

      <p className={`xp-headline ${headTone}`} role="status">
        {r.headline}
      </p>

      <table className="table">
        <caption className="sr-only">Results per variant</caption>
        <thead>
          <tr>
            <th scope="col">Variant</th>
            <th scope="col" className="num">
              Split
            </th>
            <th scope="col" className="num">
              Visitors
            </th>
            <th scope="col" className="num">
              Orders
            </th>
            <th scope="col" className="num">
              Conversion
            </th>
            <th scope="col" className="num">
              Revenue
            </th>
          </tr>
        </thead>
        <tbody>
          {r.variants.map((v, i) => (
            <tr key={v.key}>
              <th scope="row">
                {v.name} {i === 0 ? <span className="muted small">(control)</span> : null}
              </th>
              <td className="num">{v.weight}%</td>
              <td className="num">{count(v.exposures)}</td>
              <td className="num">{count(v.conversions)}</td>
              <td className="num">{rate(v.conversionRate)}</td>
              <td className="num">{formatCents(v.revenueCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {r.comparisons.map((c) => {
        const v = r.variants.find((x) => x.key === c.variant)!;
        const verdict = VERDICT[c.verdict];
        return (
          <section key={c.variant} className="xp-comparison" aria-label={`${v.name} against ${control.name}`}>
            <h3>
              {v.name} against {control.name} <Badge tone={verdict.tone}>{verdict.label}</Badge>
            </h3>
            {c.stats ? (
              <>
                <dl className="facts">
                  <div>
                    <dt>Absolute lift</dt>
                    <dd className="num-lg">{points(c.stats.absoluteLift)}</dd>
                  </div>
                  <div>
                    <dt>Relative lift</dt>
                    <dd className="num-lg">{c.stats.relativeLift === null ? "—" : relative(c.stats.relativeLift)}</dd>
                  </div>
                  <div>
                    <dt>95% confidence interval</dt>
                    <dd>
                      {points(c.stats.absoluteCi[0])} to {points(c.stats.absoluteCi[1])}
                      {c.stats.relativeCi ? (
                        <span className="block muted small">
                          {relative(c.stats.relativeCi[0])} to {relative(c.stats.relativeCi[1])} relative
                        </span>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt>p-value (two-sided z-test)</dt>
                    <dd>{pValue(c.stats.pValue)}</dd>
                  </div>
                </dl>
                <IntervalBar stats={c.stats} />
              </>
            ) : null}
            <p className="small">{c.summary}</p>
          </section>
        );
      })}

      <Section title="Checks">
        <ul className="xp-checks">
          <li>
            {r.srm ? (
              r.srm.mismatch ? (
                <>
                  <Badge tone="danger">Sample ratio mismatch</Badge> The split of visitors (
                  {r.variants.map((v) => count(v.exposures)).join(" / ")}) is far from the configured{" "}
                  {r.variants.map((v) => `${v.weight}`).join("/")} (χ² = {formatDecimal(r.srm.chiSquare, 1)}, p ={" "}
                  {pValue(r.srm.pValue)}). Something is dropping or double-counting visitors in one variant; don't act
                  on the lift until that's found.
                </>
              ) : (
                <>
                  <Badge tone="ok">Split as configured</Badge> {r.variants.map((v) => count(v.exposures)).join(" / ")}{" "}
                  visitors against an expected {r.variants.map((v) => `${v.weight}`).join("/")} split (χ² p ={" "}
                  {pValue(r.srm.pValue)}; a mismatch is flagged below 0.001).
                </>
              )
            ) : (
              "No visitors yet, so there is no split to check."
            )}
          </li>
          {r.totals.simulatedExposures > 0 ? (
            <li>
              Includes {count(r.totals.simulatedExposures)} simulated visitors (seed traffic, no orders). Visitors and
              orders from the <Link to="/storefront">Storefront</Link> page are added on top.
            </li>
          ) : null}
          <li>Each visitor counts once: their first view, and their first order after it.</li>
        </ul>
      </Section>

      <div className="xp-controls">
        <label className="select">
          <span>Traffic in the experiment</span>
          <select
            value={e.trafficPercent}
            disabled={change.isPending}
            onChange={(ev) => change.mutate({ trafficPercent: Number(ev.target.value) })}
          >
            {(TRAFFIC.includes(e.trafficPercent) ? TRAFFIC : [...TRAFFIC, e.trafficPercent].sort((a, b) => a - b)).map(
              (t) => (
                <option key={t} value={t}>
                  {t}%
                </option>
              ),
            )}
          </select>
        </label>
        {running ? (
          <button
            type="button"
            className="btn btn-danger btn-small"
            disabled={change.isPending}
            onClick={() => change.mutate({ status: "stopped" })}
          >
            Stop experiment
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={change.isPending}
            onClick={() => change.mutate({ status: "running" })}
          >
            Resume experiment
          </button>
        )}
        <p className="muted small">
          {running
            ? "Stopping shows every visitor the control and freezes these numbers."
            : "Stopped: every visitor sees the control, and nothing new is counted."}
        </p>
        {change.isError ? <p className="form-error">{errorMessage(change.error)}</p> : null}
      </div>
    </article>
  );
}

export function ExperimentsPage() {
  useDocumentTitle("Experiments");
  const q = useQuery({ queryKey: ["experiments"], queryFn: api.experiments });
  return (
    <section className="page">
      <PageHeader title="Experiments" />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <Empty>No experiments in this store.</Empty>
      ) : (
        q.data.items.map((r) => <ExperimentCard key={r.experiment.key} r={r} />)
      )}
    </section>
  );
}
