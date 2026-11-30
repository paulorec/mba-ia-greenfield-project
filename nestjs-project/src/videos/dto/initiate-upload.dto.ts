import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

export class InitiateUploadDto {
  /** Original file name, e.g. `aula.mp4`. */
  @IsString()
  @Length(1, 255)
  fileName: string;

  /** Declared MIME type; must be `video/*` (checked by the service → 415). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(127)
  contentType: string;

  /** Declared size in bytes; the upper bound (UPLOAD_MAX_SIZE_BYTES) is checked by the service → 413. */
  @IsInt()
  @Min(1)
  size: number;

  /** Optional title; defaults to `fileName` without its extension. */
  @IsOptional()
  @IsString()
  @Length(1, 255)
  title?: string;
}
