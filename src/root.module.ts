import { Module } from '@nestjs/common';
import { ConfigurationModule } from './infrastructure/configuration/configuration.module.js';

@Module({
  imports: [ConfigurationModule],
})
export class RootModule {}
