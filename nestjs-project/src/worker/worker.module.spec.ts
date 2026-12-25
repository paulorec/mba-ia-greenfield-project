import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MediaProbeService } from '../media/media-probe.service';
import { ThumbnailService } from '../media/thumbnail.service';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideosController } from '../videos/videos.controller';
import { VideoProcessingConsumer } from './video-processing.consumer';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the consumer and its storage/queue/media/repository deps and no HTTP controllers', async () => {
    // Unit spec: no DB/Redis I/O — the connection-backed providers are stubbed.
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(DataSource)
      .useValue({})
      .overrideProvider(getRepositoryToken(Video))
      .useValue({})
      .overrideProvider(getQueueToken(VIDEO_PROCESSING_QUEUE))
      .useValue({ add: jest.fn() })
      .compile();

    expect(moduleRef.get(VideoProcessingConsumer)).toBeInstanceOf(
      VideoProcessingConsumer,
    );
    expect(moduleRef.get(StorageService)).toBeInstanceOf(StorageService);
    expect(moduleRef.get(MediaProbeService)).toBeInstanceOf(MediaProbeService);
    expect(moduleRef.get(ThumbnailService)).toBeInstanceOf(ThumbnailService);
    expect(moduleRef.get(VideoProcessingProducer)).toBeInstanceOf(
      VideoProcessingProducer,
    );
    expect(() => moduleRef.get(VideosController, { strict: false })).toThrow();
  });
});
