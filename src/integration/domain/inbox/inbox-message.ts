import {
  copyDate,
  copyOptionalDate,
} from '../../../shared/domain/dates/copy-date.js';
import { InboxMessageAlreadyProcessedError } from './errors/inbox-message-already-processed.error.js';

export interface ReceiveInboxProps {
  readonly messageId: string;
  readonly consumerName: string;
  readonly payloadHash: string;
  readonly receivedAt: Date;
}

export interface InboxMessageState extends ReceiveInboxProps {
  readonly processedAt: Date | undefined;
}

export class InboxMessage {
  private constructor(
    readonly messageId: string,
    readonly consumerName: string,
    readonly payloadHash: string,
    readonly receivedAt: Date,
    private recordedProcessedAt: Date | undefined,
  ) {}

  static receive(props: ReceiveInboxProps): InboxMessage {
    return new InboxMessage(
      props.messageId,
      props.consumerName,
      props.payloadHash,
      copyDate(props.receivedAt),
      undefined,
    );
  }

  static rehydrate(state: InboxMessageState): InboxMessage {
    return new InboxMessage(
      state.messageId,
      state.consumerName,
      state.payloadHash,
      copyDate(state.receivedAt),
      copyOptionalDate(state.processedAt),
    );
  }

  get processedAt(): Date | undefined {
    return copyOptionalDate(this.recordedProcessedAt);
  }

  isProcessed(): boolean {
    return this.recordedProcessedAt !== undefined;
  }

  matchesPayload(payloadHash: string): boolean {
    return this.payloadHash === payloadHash;
  }

  markProcessed(at: Date): void {
    if (this.isProcessed()) {
      throw new InboxMessageAlreadyProcessedError(
        this.consumerName,
        this.messageId,
      );
    }

    this.recordedProcessedAt = copyDate(at);
  }
}
