import { copyDate } from '../../../../shared/domain/dates/copy-date.js';
import { CurrencyMismatchError } from '../../../../shared/domain/money/errors/currency-mismatch.error.js';
import type { Money } from '../../../../shared/domain/money/money.js';
import { InvalidLedgerEntryError } from '../errors/invalid-ledger-entry.error.js';
import { NonPositiveAmountError } from '../errors/non-positive-amount.error.js';
import { LedgerDirection } from '../value-objects/ledger-direction.js';
import { isValidWalletVersion } from '../value-objects/wallet-version.js';

export interface LedgerEntryState {
  readonly id: string;
  readonly walletId: string;
  readonly transactionId: string;
  readonly direction: LedgerDirection;
  readonly money: Money;
  readonly balanceBefore: Money;
  readonly balanceAfter: Money;
  readonly walletVersion: number;
  readonly createdAt: Date;
}

export type CreateLedgerEntryProps = LedgerEntryState;

export class WalletLedgerEntry {
  private constructor(
    readonly id: string,
    readonly walletId: string,
    readonly transactionId: string,
    readonly direction: LedgerDirection,
    readonly money: Money,
    readonly balanceBefore: Money,
    readonly balanceAfter: Money,
    readonly walletVersion: number,
    readonly createdAt: Date,
  ) {
    Object.freeze(this);
  }

  static create(props: CreateLedgerEntryProps): WalletLedgerEntry {
    const entry = WalletLedgerEntry.rehydrate(props);

    entry.assertValid();

    return entry;
  }

  static rehydrate(state: LedgerEntryState): WalletLedgerEntry {
    return new WalletLedgerEntry(
      state.id,
      state.walletId,
      state.transactionId,
      state.direction,
      state.money,
      state.balanceBefore,
      state.balanceAfter,
      state.walletVersion,
      copyDate(state.createdAt),
    );
  }

  isBalanced(): boolean {
    if (!this.hasSingleCurrency()) {
      return false;
    }

    return this.expectedBalanceAfter().equals(this.balanceAfter);
  }

  private assertValid(): void {
    if (!this.money.isPositive()) {
      throw new NonPositiveAmountError(this.money);
    }

    this.assertSingleCurrency();

    if (!this.expectedBalanceAfter().equals(this.balanceAfter)) {
      throw new InvalidLedgerEntryError(
        this.id,
        `${this.balanceBefore.toString()} ${this.direction} ${this.money.toString()} does not result in ${this.balanceAfter.toString()}`,
      );
    }

    if (this.balanceAfter.isNegative()) {
      throw new InvalidLedgerEntryError(
        this.id,
        `the balance after the entry cannot be negative, but it is ${this.balanceAfter.toString()}`,
      );
    }

    if (!isValidWalletVersion(this.walletVersion)) {
      throw new InvalidLedgerEntryError(
        this.id,
        `the wallet version must be a positive integer, but it is ${String(this.walletVersion)}`,
      );
    }
  }

  private assertSingleCurrency(): void {
    const otherCurrency = this.currencyOtherThanTheMoney();

    if (otherCurrency !== undefined) {
      throw new CurrencyMismatchError(this.money.currency, otherCurrency);
    }
  }

  private hasSingleCurrency(): boolean {
    return this.currencyOtherThanTheMoney() === undefined;
  }

  private currencyOtherThanTheMoney(): string | undefined {
    return [this.balanceBefore, this.balanceAfter].find(
      (balance) => balance.currency !== this.money.currency,
    )?.currency;
  }

  private expectedBalanceAfter(): Money {
    return this.direction === LedgerDirection.Credit
      ? this.balanceBefore.add(this.money)
      : this.balanceBefore.subtract(this.money);
  }
}
