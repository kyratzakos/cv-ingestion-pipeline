export const APPLICATION_STATUSES = ["queued", "processing", "succeeded", "failed"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

// A status as a SQL string literal. Queries build their status values with this, so a typo
// is a compile error instead of a row that silently matches nothing.
export function sqlStatus(status: ApplicationStatus): string {
  return `'${status}'`;
}
