import type { Money } from '../../../../shared/domain/money/money.js';
import { InvalidCheckedEntriesError } from '../errors/invalid-checked-entries.error.js';

export interface WalletReconciliationProps {
  readonly walletId: string;
  readonly storedBalance: Money;
  readonly calculatedBalance: Money;
  readonly checkedEntries: number;
}

export class WalletReconciliation {
  readonly walletId: string;
  readonly storedBalance: Money;
  readonly calculatedBalance: Money;
  readonly checkedEntries: number;
  readonly difference: Money;

  private constructor(props: WalletReconciliationProps) {
    this.walletId = props.walletId;
    this.storedBalance = props.storedBalance;
    this.calculatedBalance = props.calculatedBalance;
    this.checkedEntries = props.checkedEntries;
    this.difference = props.storedBalance.subtract(props.calculatedBalance);
  }

  static of(props: WalletReconciliationProps): WalletReconciliation {
    const isValidCount =
      Number.isInteger(props.checkedEntries) && props.checkedEntries >= 0;

    if (!isValidCount) {
      throw new InvalidCheckedEntriesError(props.checkedEntries);
    }

    return new WalletReconciliation(props);
  }

  isConsistent(): boolean {
    return this.difference.isZero();
  }
}
