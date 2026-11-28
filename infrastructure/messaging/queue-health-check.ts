import { GetQueueUrlCommand, type SQSClient } from '@aws-sdk/client-sqs';
import {
  DependencyHealthCheckPort,
  type DependencyHealthReport,
} from '../../src/modules/operations/application/ports/dependency-health-check.port.js';
import {
  healthyReport,
  unhealthyReport,
} from '../../src/modules/operations/application/use-cases/check-readiness/dependency-health-reports.js';

export class QueueHealthCheck extends DependencyHealthCheckPort {
  readonly dependency = 'sqs';

  constructor(
    private readonly queueClient: SQSClient,
    private readonly queueNames: readonly string[],
  ) {
    super();
  }

  async check(): Promise<DependencyHealthReport> {
    const reachability = await Promise.all(
      this.queueNames.map(async (queueName) => ({
        queueName,
        isReachable: await this.isReachable(queueName),
      })),
    );
    const unreachableQueues = reachability
      .filter((queue) => !queue.isReachable)
      .map((queue) => queue.queueName);

    if (unreachableQueues.length > 0) {
      return unhealthyReport(
        this.dependency,
        `Unreachable queues: ${unreachableQueues.join(', ')}`,
      );
    }

    return healthyReport(this.dependency);
  }

  private async isReachable(queueName: string): Promise<boolean> {
    try {
      await this.queueClient.send(
        new GetQueueUrlCommand({ QueueName: queueName }),
      );

      return true;
    } catch {
      return false;
    }
  }
}
