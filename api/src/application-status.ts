export const APPLICATION_STATUSES = ["queued", "processing", "succeeded", "failed"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export function sqlStatus(status: ApplicationStatus): string {
  return `'${status}'`;
}
