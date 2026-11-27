import { GetQueueUrlCommand, type SQSClient } from '@aws-sdk/client-sqs';
import {
  DependencyHealthCheckPort,
  type DependencyHealthReport,
} from '../../src/modules/health/application/ports/dependency-health-check.port.js';

export class QueueHealthCheck extends DependencyHealthCheckPort {
  readonly dependency = 'sqs';

  constructor(
    private readonly queueClient: SQSClient,
    private readonly queueNames: readonly string[],
  ) {
    super();
  }

  async check(): Promise<DependencyHealthReport> {
    const results = await Promise.allSettled(
      this.queueNames.map((queueName) =>
        this.queueClient.send(new GetQueueUrlCommand({ QueueName: queueName })),
      ),
    );
    const unreachableQueues = this.queueNames.filter(
      (_queueName, index) => results[index]?.status === 'rejected',
    );

    if (unreachableQueues.length > 0) {
      return {
        dependency: this.dependency,
        healthy: false,
        details: `Unreachable queues: ${unreachableQueues.join(', ')}`,
      };
    }

    return { dependency: this.dependency, healthy: true, details: undefined };
  }
}
