import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { User } from '../../src/users/entities/user.entity';
import { useTestQueuePrefix } from '../../src/test/queue';
import { useTestBucket } from '../../src/test/storage';

export interface VideosE2eContext {
  app: INestApplication<App>;
  moduleRef: TestingModule;
  dataSource: DataSource;
}

/**
 * Boots the full API like main.ts (global ValidationPipe + filters) against the
 * real Compose services, using the test bucket and test queue prefix (TD-15).
 */
export async function bootstrapVideosApp(): Promise<VideosE2eContext> {
  useTestBucket();
  useTestQueuePrefix();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  return { app, moduleRef, dataSource: moduleRef.get(DataSource) };
}

export interface AuthenticatedUser {
  userId: string;
  accessToken: string;
}

/** Registers a user (channel auto-created), marks it confirmed and logs in. */
export async function createAuthenticatedUser(
  ctx: VideosE2eContext,
  email: string,
  password = 'password123',
): Promise<AuthenticatedUser> {
  // Auth endpoints are rate limited; isolate each helper call from that state.
  ctx.moduleRef.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();

  const server = ctx.app.getHttpServer();
  const registered = await request(server)
    .post('/auth/register')
    .send({ email, password })
    .expect(201);
  const userId = (registered.body as { id: string }).id;

  await ctx.dataSource
    .getRepository(User)
    .update({ id: userId }, { is_confirmed: true });

  const login = await request(server)
    .post('/auth/login')
    .send({ email, password })
    .expect(200);

  return {
    userId,
    accessToken: (login.body as { access_token: string }).access_token,
  };
}
