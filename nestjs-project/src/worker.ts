import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';

/** video-worker entrypoint (phase-03-videos/TD-08): no HTTP server, only the queue consumer. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Video worker consuming video-processing', 'Worker');
}
void bootstrap();
