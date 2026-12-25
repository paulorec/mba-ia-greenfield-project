/** The source cannot be read as a video (ffprobe failed or found no video stream). */
export class MediaSourceUnreadableError extends Error {
  constructor(reason: string) {
    super(`Media source is unreadable: ${reason}`);
    this.name = 'MediaSourceUnreadableError';
  }
}
