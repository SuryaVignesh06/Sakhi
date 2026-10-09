/**
 * The event channel a scheduled job runs on. Kept apart from runner.ts so
 * the tool registry can tell an unattended run without importing the
 * scheduler (and, through it, the database).
 */
export const JOB_CHANNEL_PREFIX = 'job:';
export const isUnattended = (channel: string | undefined) => !!channel?.startsWith(JOB_CHANNEL_PREFIX);
