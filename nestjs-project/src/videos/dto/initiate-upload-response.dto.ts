import { ApiProperty } from '@nestjs/swagger';

export class UploadPartUrlDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ description: 'Presigned UploadPart URL (PUT the part bytes)' })
  url: string;
}

export class InitiateUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  videoId: string;

  @ApiProperty({ example: 'kq3G7xZr0aQ' })
  publicId: string;

  @ApiProperty({ enum: ['draft'], example: 'draft' })
  status: 'draft';

  @ApiProperty({ description: 'S3 multipart UploadId' })
  uploadId: string;

  @ApiProperty({
    example: 67108864,
    description: 'Part size in bytes; the last part may be smaller',
  })
  partSize: number;

  @ApiProperty({ type: [UploadPartUrlDto] })
  parts: UploadPartUrlDto[];

  @ApiProperty({ format: 'date-time', description: 'Expiry of the part URLs' })
  expiresAt: string;
}
