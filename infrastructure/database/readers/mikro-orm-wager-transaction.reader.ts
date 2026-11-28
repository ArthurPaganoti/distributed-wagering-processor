import type { MikroORM } from '@mikro-orm/postgresql';
import { WagerTransactionReaderPort } from '../../../src/modules/wagering/application/ports/wager-transaction-reader.port.js';
import type { WagerTransaction } from '../../../src/modules/wagering/domain/wager-transaction.js';
import { wagerTransactionFromRow } from '../mappers/wager-transaction.mapper.js';
import { WagerTransactionRecord } from '../records/wager-transaction.record.js';
import { translateTransientFailure } from '../translate-transient-failure.js';

export class MikroOrmWagerTransactionReader extends WagerTransactionReaderPort {
  constructor(private readonly objectRelationalMapper: MikroORM) {
    super();
  }

  async findById(transactionId: string): Promise<WagerTransaction | undefined> {
    return this.findOne({ id: transactionId });
  }

  async findByExternalTransactionId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | undefined> {
    return this.findOne({ providerId, externalTransactionId });
  }

  private async findOne(
    where: Partial<
      Record<'id' | 'providerId' | 'externalTransactionId', string>
    >,
  ): Promise<WagerTransaction | undefined> {
    const row = await translateTransientFailure(() =>
      this.objectRelationalMapper.em
        .fork()
        .findOne(WagerTransactionRecord, where, { disableIdentityMap: true }),
    );
    return row === null ? undefined : wagerTransactionFromRow(row);
  }
}
