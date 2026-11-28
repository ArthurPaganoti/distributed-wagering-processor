import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { MikroOrmInboxRepository } from '../../../../infrastructure/database/repositories/mikro-orm-inbox.repository.js';
import { InboxMessage } from '../../../../src/integration/domain/inbox/inbox-message.js';
import { WageringTestApplication } from '../../../support/wagering-test-application.js';

let application: WageringTestApplication;

beforeAll(async () => {
  application = await WageringTestApplication.start();
});

afterAll(async () => {
  await application.stop();
});

const receivedAt = new Date('2026-11-28T12:00:00.000Z');

function message(
  messageId = `message-${crypto.randomUUID()}`,
  consumerName = 'consumer-1',
) {
  return InboxMessage.receive({
    messageId,
    consumerName,
    payloadHash: 'c'.repeat(64),
    receivedAt,
  });
}

describe('MikroOrmInboxRepository', () => {
  it('receives a message once and reports the second time as already received', async () => {
    const first = message();

    const received = await application.unitOfWork.run((repositories) =>
      repositories.inbox.receive(first),
    );
    const again = await application.unitOfWork.run((repositories) =>
      repositories.inbox.receive(message(first.messageId)),
    );

    expect(received).toBe(true);
    expect(again).toBe(false);
  });

  it('keeps the same message id apart for each consumer', async () => {
    const first = message();

    await application.unitOfWork.run((repositories) =>
      repositories.inbox.receive(first),
    );

    expect(
      await application.unitOfWork.run((repositories) =>
        repositories.inbox.receive(message(first.messageId, 'consumer-2')),
      ),
    ).toBe(true);
  });

  it('finds a received message and records when it was processed', async () => {
    const received = message();
    const processedAt = new Date('2026-11-28T12:00:01.000Z');

    const found = await application.unitOfWork.run(async (repositories) => {
      await repositories.inbox.receive(received);
      received.markProcessed(processedAt);
      await repositories.inbox.markProcessed(received);

      return repositories.inbox.find('consumer-1', received.messageId);
    });

    expect(found?.payloadHash).toBe('c'.repeat(64));
    expect(found?.receivedAt).toEqual(receivedAt);
    expect(found?.processedAt).toEqual(processedAt);
  });

  it('finds nothing for a message that never arrived', async () => {
    expect(
      await application.unitOfWork.run((repositories) =>
        repositories.inbox.find('consumer-1', 'missing'),
      ),
    ).toBeUndefined();
  });

  it('makes the second of two simultaneous receptions wait and then see the first', async () => {
    const messageId = `message-${crypto.randomUUID()}`;

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        application.unitOfWork.run((repositories) =>
          repositories.inbox.receive(message(messageId)),
        ),
      ),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('undoes the reception when the work fails', async () => {
    const received = message();

    await application.unitOfWork
      .run(async (repositories) => {
        await repositories.inbox.receive(received);
        throw new Error('the work failed');
      })
      .catch(() => undefined);

    expect(
      await new MikroOrmInboxRepository(
        application.objectRelationalMapper.em.fork(),
      ).find('consumer-1', received.messageId),
    ).toBeUndefined();
  });
});
