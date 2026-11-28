import type { MikroORM } from '@mikro-orm/postgresql';
import {
  DependencyHealthCheckPort,
  type DependencyHealthReport,
} from '../../src/modules/operations/application/ports/dependency-health-check.port.js';
import { healthyReport } from '../../src/modules/operations/application/use-cases/check-readiness/dependency-health-reports.js';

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
