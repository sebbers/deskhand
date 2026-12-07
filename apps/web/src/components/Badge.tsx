import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "info" | "ok" | "warn" | "danger" | "accent";

export function Badge({
  tone = "neutral",
  children,
  title,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

/**
 * An order that was charged twice: red while the store still holds the extra, calm once it has
 * been refunded. Both facts come from the server (policy.ts duplicateChargeState).
 */
export function DuplicateChargeBadge({ charged, refunded }: { charged: boolean; refunded?: boolean }) {
  if (!charged) return null;
  return refunded ? (
    <Badge tone="neutral">Duplicate charge refunded</Badge>
  ) : (
    <Badge tone="danger">Duplicate charge</Badge>
  );
}

const STATUS_TONES: Record<string, BadgeTone> = {
  active: "ok",
  open: "warn",
  answered: "ok",
  closed: "neutral",
  executed: "ok",
  finished: "ok",
  approved: "ok",
  pending: "warn",
  running: "info",
  awaiting_approval: "warn",
  past_due: "warn",
  revoked: "danger",
  failed: "danger",
  canceled: "neutral",
  cancelled: "neutral",
  declined: "neutral",
  expired: "neutral",
  stopped: "neutral",
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONES[status] ?? "neutral"}>{status.replace(/_/g, " ")}</Badge>;
}
