import { ApiProperty } from '@nestjs/swagger';

export class CompleteUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  videoId: string;

  @ApiProperty({ example: 'kq3G7xZr0aQ' })
  publicId: string;

  @ApiProperty({ enum: ['processing'], example: 'processing' })
  status: 'processing';
}
