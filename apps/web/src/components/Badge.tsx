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
