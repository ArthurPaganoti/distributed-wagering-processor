import { copyDate } from '../../../../shared/domain/dates/copy-date.js';
import { CurrencyMismatchError } from '../../../../shared/domain/money/errors/currency-mismatch.error.js';
import { Money } from '../../../../shared/domain/money/money.js';
import { InsufficientFundsError } from '../errors/insufficient-funds.error.js';
import { NegativeInitialBalanceError } from '../errors/negative-initial-balance.error.js';
import { NonPositiveAmountError } from '../errors/non-positive-amount.error.js';
import { OpeningMovementRequiredError } from '../errors/opening-movement-required.error.js';
import { LedgerDirection } from '../value-objects/ledger-direction.js';
import { firstWalletVersion } from '../value-objects/wallet-version.js';
import { WalletLedgerEntry } from './wallet-ledger-entry.js';

export interface WalletMovement {
  readonly ledgerEntryId: string;
  readonly transactionId: string;
  readonly occurredAt: Date;
}

export interface OpenWalletProps {
  readonly id: string;
  readonly playerId: string;
  readonly initialBalance: Money;
  readonly openedAt: Date;
  readonly openingMovement?: Omit<WalletMovement, 'occurredAt'>;
}

export interface OpenedWallet {
  readonly wallet: Wallet;
  readonly openingEntry: WalletLedgerEntry | undefined;
}

export interface WalletState {
  readonly id: string;
  readonly playerId: string;
  readonly currency: string;
  readonly balance: Money;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export class Wallet {
  private constructor(
    readonly id: string,
    readonly playerId: string,
    readonly currency: string,
    private currentBalance: Money,
    private currentVersion: number,
    readonly createdAt: Date,
    private lastUpdatedAt: Date,
  ) {}

  static open(props: OpenWalletProps): OpenedWallet {
    const { id, playerId, initialBalance, openedAt, openingMovement } = props;

    if (initialBalance.isNegative()) {
      throw new NegativeInitialBalanceError(initialBalance);
    }

    const wallet = new Wallet(
      id,
      playerId,
      initialBalance.currency,
      initialBalance,
      firstWalletVersion,
      copyDate(openedAt),
      copyDate(openedAt),
    );

    if (initialBalance.isZero()) {
      return { wallet, openingEntry: undefined };
    }

    if (openingMovement === undefined) {
      throw new OpeningMovementRequiredError(id);
    }

    const openingEntry = WalletLedgerEntry.create({
      id: openingMovement.ledgerEntryId,
      walletId: id,
      transactionId: openingMovement.transactionId,
      direction: LedgerDirection.Credit,
      money: initialBalance,
      balanceBefore: Money.zero(initialBalance.currency),
      balanceAfter: initialBalance,
      walletVersion: firstWalletVersion,
      createdAt: openedAt,
    });

    return { wallet, openingEntry };
  }

  static rehydrate(state: WalletState): Wallet {
    return new Wallet(
      state.id,
      state.playerId,
      state.currency,
      state.balance,
      state.version,
      copyDate(state.createdAt),
      copyDate(state.updatedAt),
    );
  }

  get balance(): Money {
    return this.currentBalance;
  }

  get version(): number {
    return this.currentVersion;
  }

  get updatedAt(): Date {
    return copyDate(this.lastUpdatedAt);
  }

  isOwnedBy(playerId: string): boolean {
    return this.playerId === playerId;
  }

  debit(money: Money, movement: WalletMovement): WalletLedgerEntry {
    this.assertMovementAmount(money);

    if (this.currentBalance.isLessThan(money)) {
      throw new InsufficientFundsError(this.id, this.currentBalance, money);
    }

    return this.apply(
      LedgerDirection.Debit,
      money,
      this.currentBalance.subtract(money),
      movement,
    );
  }

  credit(money: Money, movement: WalletMovement): WalletLedgerEntry {
    this.assertMovementAmount(money);

    return this.apply(
      LedgerDirection.Credit,
      money,
      this.currentBalance.add(money),
      movement,
    );
  }

  private apply(
    direction: LedgerDirection,
    money: Money,
    balanceAfter: Money,
    movement: WalletMovement,
  ): WalletLedgerEntry {
    const entry = WalletLedgerEntry.create({
      id: movement.ledgerEntryId,
      walletId: this.id,
      transactionId: movement.transactionId,
      direction,
      money,
      balanceBefore: this.currentBalance,
      balanceAfter,
      walletVersion: this.currentVersion + 1,
      createdAt: movement.occurredAt,
    });

    this.currentBalance = entry.balanceAfter;
    this.currentVersion = entry.walletVersion;
    this.lastUpdatedAt = copyDate(movement.occurredAt);

    return entry;
  }

  private assertMovementAmount(money: Money): void {
    this.assertSameCurrency(money);

    if (!money.isPositive()) {
      throw new NonPositiveAmountError(money);
    }
  }

  private assertSameCurrency(money: Money): void {
    if (money.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, money.currency);
    }
  }
}
