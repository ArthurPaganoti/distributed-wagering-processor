import { Module } from '@nestjs/common';
import { ConfigurationModule } from './infrastructure/configuration/configuration.module.js';
import { PersistenceModule } from './infrastructure/persistence/persistence.module.js';

@Module({
  imports: [ConfigurationModule, PersistenceModule],
})
export class RootModule {}
