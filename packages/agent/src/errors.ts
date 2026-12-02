/**
 * Provider-neutral errors. Adapters map their SDK's typed errors (never message text) to these.
 * Messages carry the kind and HTTP status only, never request headers or keys (D11).
 */
export type ProviderErrorKind =
  "aborted" | "auth" | "bad_request" | "rate_limit" | "overloaded" | "server" | "connection" | "unknown";

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly kind: ProviderErrorKind,
    readonly status?: number,
  ) {
    super(`${provider}: ${kind}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "ProviderError";
  }
  get retryable(): boolean {
    return (
      this.kind === "rate_limit" || this.kind === "overloaded" || this.kind === "server" || this.kind === "connection"
    );
  }
}

/** A model with no configured price. Thrown at run start unless DESKHAND_ALLOW_UNPRICED=1. */
export class UnpricedModelError extends Error {
  constructor(readonly model: string) {
    super(
      `no price configured for model "${model}". Add it to DESKHAND_PRICES, or set DESKHAND_ALLOW_UNPRICED=1 to run with cost recorded as 0 (the spend cap can't see those runs).`,
    );
    this.name = "UnpricedModelError";
  }
}
