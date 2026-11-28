import { describe, expect, it } from 'bun:test';
import { ConcurrentWalletUpdateError } from '../../../../../../src/modules/wallet/application/errors/concurrent-wallet-update.error.js';
import { WalletAlreadyExistsError } from '../../../../../../src/modules/wallet/application/errors/wallet-already-exists.error.js';
import { WalletNotFoundError } from '../../../../../../src/modules/wallet/application/errors/wallet-not-found.error.js';
import { ApplicationError } from '../../../../../../src/shared/errors/application.error.js';

describe('WalletNotFoundError', () => {
  it('carries a stable code and the wallet', () => {
    const error = new WalletNotFoundError('wallet-1');

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('WalletNotFoundError');
    expect(error.code).toBe('WALLET_NOT_FOUND');
    expect(error.walletId).toBe('wallet-1');
    expect(error.message).toBe('The wallet wallet-1 does not exist');
  });
});

describe('WalletAlreadyExistsError', () => {
  it('carries a stable code, the player and the currency', () => {
    const error = new WalletAlreadyExistsError('player-1', 'BRL');

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('WalletAlreadyExistsError');
    expect(error.code).toBe('WALLET_ALREADY_EXISTS');
    expect(error.playerId).toBe('player-1');
    expect(error.currency).toBe('BRL');
    expect(error.message).toBe(
      'The player player-1 already has a wallet in BRL',
    );
  });
});

describe('ConcurrentWalletUpdateError', () => {
  it('carries a stable code, the wallet and the expected version', () => {
    const error = new ConcurrentWalletUpdateError('wallet-1', 4);

    expect(error).toBeInstanceOf(ApplicationError);
    expect(error.name).toBe('ConcurrentWalletUpdateError');
    expect(error.code).toBe('CONCURRENT_WALLET_UPDATE');
    expect(error.walletId).toBe('wallet-1');
    expect(error.expectedVersion).toBe(4);
    expect(error.message).toBe(
      'The wallet wallet-1 was no longer at version 4 when the movement was recorded',
    );
  });
});
