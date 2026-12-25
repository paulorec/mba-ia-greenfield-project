/** Persisted in `videos.failure_reason` (plan → Error Catalog → Processing failure reasons, TD-12). */
export enum ProcessingFailureReason {
  SOURCE_UNREADABLE = 'SOURCE_UNREADABLE',
  THUMBNAIL_FAILED = 'THUMBNAIL_FAILED',
  PROCESSING_FAILED = 'PROCESSING_FAILED',
}

const UNRECOVERABLE_REASONS: ReadonlySet<string> = new Set([
  ProcessingFailureReason.SOURCE_UNREADABLE,
  ProcessingFailureReason.THUMBNAIL_FAILED,
]);

export function isUnrecoverableReason(
  value: string,
): value is ProcessingFailureReason {
  return UNRECOVERABLE_REASONS.has(value);
}
