import { ApiProperty } from '@nestjs/swagger';
import { Video, VideoStatus } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  videoId: string;

  @ApiProperty({
    example: 'kq3G7xZr0aQ',
    description: 'Unique 11-char public id',
  })
  publicId: string;

  @ApiProperty({ example: 'aula' })
  title: string;

  @ApiProperty({ example: 'aula.mp4' })
  originalFilename: string;

  @ApiProperty({ enum: VideoStatus, enumName: 'VideoStatus' })
  status: VideoStatus;

  @ApiProperty({ example: 'video/mp4' })
  mimeType: string;

  @ApiProperty({ example: 157286400 })
  sizeBytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 3.003 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audioCodec: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'SOURCE_UNREADABLE',
    description: 'Set when status is failed',
  })
  failureReason: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Presigned GET URL of the thumbnail, once processing produced one',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  processedAt: string | null;
}

/** Entity → response. `presignThumbnail` is only called when a thumbnail exists. */
export async function toVideoResponse(
  video: Video,
  presignThumbnail: (key: string) => Promise<string>,
): Promise<VideoResponseDto> {
  return {
    videoId: video.id,
    publicId: video.public_id,
    title: video.title,
    originalFilename: video.original_filename,
    status: video.status,
    mimeType: video.mime_type,
    sizeBytes: video.size_bytes,
    durationSeconds: video.duration_seconds ?? null,
    width: video.width ?? null,
    height: video.height ?? null,
    videoCodec: video.video_codec ?? null,
    audioCodec: video.audio_codec ?? null,
    failureReason: video.failure_reason ?? null,
    thumbnailUrl: video.thumbnail_key
      ? await presignThumbnail(video.thumbnail_key)
      : null,
    createdAt: video.created_at.toISOString(),
    processedAt: video.processed_at ? video.processed_at.toISOString() : null,
  };
}
