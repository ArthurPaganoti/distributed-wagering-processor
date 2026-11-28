export interface ReceivedQueueMessage {
  readonly queueMessageId: string;
  readonly body: string;
  readonly receiveCount: number;
}

export const QueueDecisionKind = {
  Acknowledge: 'ACKNOWLEDGE',
  Retry: 'RETRY',
  DeadLetter: 'DEAD_LETTER',
} as const;

export type QueueDecision =
  | { readonly kind: typeof QueueDecisionKind.Acknowledge }
  | {
      readonly kind: typeof QueueDecisionKind.Retry;
      readonly delaySeconds: number;
      readonly reason: string;
    }
  | {
      readonly kind: typeof QueueDecisionKind.DeadLetter;
      readonly reason: string;
    };

export abstract class QueueMessageHandler {
  abstract handle(message: ReceivedQueueMessage): Promise<QueueDecision>;
}
