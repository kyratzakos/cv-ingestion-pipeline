export const APPLICATION_STATUSES = ["queued", "processing", "succeeded", "failed"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const ACTIVE_STATUSES: readonly ApplicationStatus[] = ["queued", "processing"];

export function statuses(...values: ApplicationStatus[]): ApplicationStatus[] {
  return values;
}
