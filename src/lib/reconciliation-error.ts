export type ReconciliationCategory =
  | "candidate_query"
  | "claim"
  | "account_lookup"
  | "credential_lookup"
  | "token_refresh"
  | "provider_status"
  | "result_write"
  | "reconnect_required"
  | "destination_mismatch";

export class ReconciliationError extends Error {
  readonly category: ReconciliationCategory;

  constructor(category: ReconciliationCategory, message: string, options?: ErrorOptions) {
    super(message, options);
    this.category = category;
  }
}
