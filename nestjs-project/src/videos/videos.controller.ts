import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Redirect,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideoUploadsService } from './video-uploads.service';
import { type PlaybackMode, VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadsService: VideoUploadsService,
    private readonly videosService: VideosService,
  ) {}

  @Post('uploads')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft in the caller channel and opens an S3 multipart upload. Returns one presigned URL per part: the client PUTs each part directly to storage (the file never goes through the API), then calls POST /videos/{id}/uploads/complete.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload opened',
    type: InitiateUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 413,
    description: 'FILE_TOO_LARGE — size above UPLOAD_MAX_SIZE_BYTES',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 415,
    description: 'UNSUPPORTED_MEDIA_TYPE — contentType is not video/*',
    schema: errorSchema,
  })
  async initiateUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    return this.videoUploadsService.initiate(user.sub, dto);
  }

  @Post(':id/uploads/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Completes the multipart upload, checks the stored object against the declared size, moves the video from draft to processing and enqueues background processing (metadata + thumbnail).',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'videoId from POST /videos/uploads',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; processing enqueued',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'id is not a uuid',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND — no such video in the caller channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_VIDEO_STATE — video is not a draft; UPLOAD_INCOMPLETE — no parts uploaded or size mismatch (the draft is removed)',
    schema: errorSchema,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CompleteUploadResponseDto> {
    return this.videoUploadsService.complete(user.sub, id);
  }

  @Delete(':id/uploads')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Cancel a video upload',
    description:
      'Aborts the in-progress multipart upload and deletes the draft video.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: 204,
    description: 'Upload cancelled and draft removed',
  })
  @ApiResponse({
    status: 400,
    description: 'id is not a uuid',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND — no such video in the caller channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'INVALID_VIDEO_STATE — video is not a draft',
    schema: errorSchema,
  })
  async abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.videoUploadsService.abort(user.sub, id);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video by its public id',
    description:
      'Unique video URL. Returns the processing status (draft → processing → ready | failed), the extracted metadata and a presigned thumbnail URL once processing produced one. Owner only.',
  })
  @ApiParam({ name: 'publicId', example: 'kq3G7xZr0aQ' })
  @ApiOkResponse({ type: VideoResponseDto })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiNotFoundResponse({
    description: 'VIDEO_NOT_FOUND — no such public id in the caller channel',
    schema: errorSchema,
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    const video = await this.videosService.findOwnedByPublicId(
      user.sub,
      publicId,
    );
    return this.videosService.toResponse(video);
  }

  @Get(':publicId/stream')
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Redirects (302) to a short-lived presigned URL for inline playback. The storage answers Range requests with 206 Partial Content. Owner only, ready videos only.',
  })
  @ApiParam({ name: 'publicId', example: 'kq3G7xZr0aQ' })
  @ApiResponse({
    status: 302,
    description:
      'Location: presigned GET URL of the video (Content-Type = video mime type)',
  })
  @PlaybackErrorResponses()
  async stream(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; statusCode: number }> {
    return this.playbackRedirect(user, publicId, 'stream');
  }

  @Get(':publicId/download')
  @Redirect()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Redirects (302) to a short-lived presigned URL that forces a download with the original file name. Owner only, ready videos only.',
  })
  @ApiParam({ name: 'publicId', example: 'kq3G7xZr0aQ' })
  @ApiResponse({
    status: 302,
    description:
      'Location: presigned GET URL with Content-Disposition: attachment; filename="<original filename>"',
  })
  @PlaybackErrorResponses()
  async download(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<{ url: string; statusCode: number }> {
    return this.playbackRedirect(user, publicId, 'download');
  }

  private async playbackRedirect(
    user: JwtPayload,
    publicId: string,
    mode: PlaybackMode,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.videosService.getPlaybackUrl(
      user.sub,
      publicId,
      mode,
    );
    return { url, statusCode: HttpStatus.FOUND };
  }
}

function PlaybackErrorResponses(): MethodDecorator {
  return applyDecorators(
    ApiResponse({
      status: 401,
      description: 'Missing or invalid access token',
      schema: errorSchema,
    }),
    ApiNotFoundResponse({
      description: 'VIDEO_NOT_FOUND — no such public id in the caller channel',
      schema: errorSchema,
    }),
    ApiResponse({
      status: 409,
      description: 'VIDEO_NOT_READY — video status is not ready',
      schema: errorSchema,
    }),
  );
}
