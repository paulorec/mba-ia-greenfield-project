/**
 * Single source of truth for object keys in the videos bucket
 * (phase-03-videos plan → Data Model → Storage objects).
 */
export const sourceKey = (videoId: string): string =>
  `videos/${videoId}/source`;

export const thumbnailKey = (videoId: string): string =>
  `videos/${videoId}/thumbnail.jpg`;
