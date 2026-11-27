import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthenticationModule } from '../infrastructure/authentication/authentication.module.js';
import { ConfigurationModule } from '../infrastructure/configuration/configuration.module.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';
import { AuthenticationGuard } from './presentation/http/authentication/authentication.guard.js';

@Module({
  imports: [ConfigurationModule, DatabaseModule, AuthenticationModule],
  providers: [{ provide: APP_GUARD, useClass: AuthenticationGuard }],
})
export class RootModule {}
