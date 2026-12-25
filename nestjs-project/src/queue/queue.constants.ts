import type { JobsOptions } from 'bullmq';

/** Queue and job contract shared by the API (producer) and the video worker (consumer). */
export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export interface ProcessVideoJobData {
  videoId: string;
}

/** phase-03-videos plan → Events/Messages (TD-07, TD-08, TD-12). `jobId` is set per job. */
export const PROCESS_VIDEO_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
};
