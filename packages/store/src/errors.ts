/**
 * Errors the store services raise. The agent turns them into tool error results; the API turns
 * them into HTTP answers. `not_found` covers ids from another store too (D13).
 */
export type StoreErrorCode = "not_found" | "invalid" | "conflict" | "limit";

export class StoreError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

export const notFound = (what: string) => new StoreError("not_found", `${what} not found`);
