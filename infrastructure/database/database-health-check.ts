import type { MikroORM } from '@mikro-orm/postgresql';
import { healthyReport } from '../../src/modules/health/application/dependency-health-reports.js';
import {
  DependencyHealthCheckPort,
  type DependencyHealthReport,
} from '../../src/modules/health/application/ports/dependency-health-check.port.js';

export class DatabaseHealthCheck extends DependencyHealthCheckPort {
  readonly dependency = 'postgres';

  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async check(): Promise<DependencyHealthReport> {
    await this.objectRelationalMapper.em.getConnection().execute('SELECT 1');

    return healthyReport(this.dependency);
  }
}
