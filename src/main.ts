import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ApplicationModule } from './application.module.js';

async function bootstrap() {
  const application = await NestFactory.create(ApplicationModule);
  application.enableShutdownHooks();
  await application.listen(process.env.PORT ?? 3000);
}
await bootstrap();
