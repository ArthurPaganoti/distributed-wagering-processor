import { Module } from '@nestjs/common';
import { ConfigurationModule } from '../infrastructure/configuration/configuration.module.js';
import { DatabaseModule } from '../infrastructure/database/database.module.js';

@Module({
  imports: [ConfigurationModule, DatabaseModule],
})
export class RootModule {}
