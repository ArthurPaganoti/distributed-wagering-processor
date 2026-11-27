import { SQSClient } from '@aws-sdk/client-sqs';
import type { AwsConfiguration } from '../configuration/aws/aws-configuration.js';

export function createQueueClient(configuration: AwsConfiguration): SQSClient {
  return new SQSClient({
    region: configuration.region,
    endpoint: configuration.endpointUrl,
    credentials: {
      accessKeyId: configuration.accessKeyId,
      secretAccessKey: configuration.secretAccessKey,
    },
  });
}
