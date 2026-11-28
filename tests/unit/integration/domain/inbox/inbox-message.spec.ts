import { describe, expect, it } from 'bun:test';
import { InboxMessageConflictError } from '../../../../../src/integration/application/errors/inbox-message-conflict.error.js';
import { InboxMessageAlreadyProcessedError } from '../../../../../src/integration/domain/inbox/errors/inbox-message-already-processed.error.js';
import { InboxMessage } from '../../../../../src/integration/domain/inbox/inbox-message.js';
import { ApplicationError } from '../../../../../src/shared/errors/application.error.js';
import { DomainError } from '../../../../../src/shared/errors/domain.error.js';

const receivedAt = new Date('2026-11-28T10:00:00.000Z');
const processedAt = new Date('2026-11-28T10:00:01.000Z');

function received(): InboxMessage {
  return InboxMessage.receive({
    messageId: 'message-1',
    consumerName: 'consumer-1',
    payloadHash: 'hash-1',
    receivedAt,
  });
}

describe('InboxMessage', () => {
  it('is received without being processed', () => {
    const message = received();

    expect(message.messageId).toBe('message-1');
    expect(message.consumerName).toBe('consumer-1');
    expect(message.payloadHash).toBe('hash-1');
    expect(message.receivedAt).toEqual(receivedAt);
    expect(message.processedAt).toBeUndefined();
    expect(message.isProcessed()).toBe(false);
  });

  it('records when it was processed', () => {
    const message = received();

    message.markProcessed(processedAt);

    expect(message.isProcessed()).toBe(true);
    expect(message.processedAt).toEqual(processedAt);
  });

  it('refuses to be processed twice', () => {
    const message = received();

    message.markProcessed(processedAt);

    expect(() => {
      message.markProcessed(new Date());
    }).toThrow(InboxMessageAlreadyProcessedError);
    expect(message.processedAt).toEqual(processedAt);
  });

  it('compares the payload it was received with', () => {
    expect(received().matchesPayload('hash-1')).toBe(true);
    expect(received().matchesPayload('hash-2')).toBe(false);
  });

  it('rebuilds a processed message', () => {
    const message = InboxMessage.rehydrate({
      messageId: 'message-1',
      consumerName: 'consumer-1',
      payloadHash: 'hash-1',
      receivedAt,
      processedAt,
    });

    expect(message.isProcessed()).toBe(true);
    expect(message.processedAt).toEqual(processedAt);
  });

  it('rebuilds a message that was not processed', () => {
    const message = InboxMessage.rehydrate({
      messageId: 'message-1',
      consumerName: 'consumer-1',
      payloadHash: 'hash-1',
      receivedAt,
      processedAt: undefined,
    });

    expect(message.isProcessed()).toBe(false);
  });

  it('does not share dates with whoever created it', () => {
    const date = new Date(receivedAt.getTime());
    const message = InboxMessage.receive({
      messageId: 'message-1',
      consumerName: 'consumer-1',
      payloadHash: 'hash-1',
      receivedAt: date,
    });

    message.markProcessed(processedAt);

    date.setUTCFullYear(2000);
    message.processedAt?.setUTCFullYear(2001);

    expect(message.receivedAt).toEqual(receivedAt);
    expect(message.processedAt).toEqual(processedAt);
  });
});

describe('InboxMessageAlreadyProcessedError', () => {
  it('carries a stable code, the consumer and the message', () => {
    const error = new InboxMessageAlreadyProcessedError(
      'consumer-1',
      'message-1',
    );

    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('InboxMessageAlreadyProcessedError');
    expect(error.code).toBe('INBOX_MESSAGE_ALREADY_PROCESSED');
    expect(error.consumerName).toBe('consumer-1');
    expect(error.messageId).toBe('message-1');
    expect(error.message).toBe(
      'The message message-1 was already processed by consumer-1',
    );
  });
});

describe('InboxMessageConflictError', () => {
  it('carries a stable code, the consumer and the message', () => {
    const error = new InboxMessageConflictError('consumer-1', 'message-1');

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('InboxMessageConflictError');
    expect(error.code).toBe('INBOX_MESSAGE_CONFLICT');
    expect(error.consumerName).toBe('consumer-1');
    expect(error.messageId).toBe('message-1');
    expect(error.message).toBe(
      'The message message-1 was already received by consumer-1 with a different content',
    );
  });
});
