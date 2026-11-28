import { describe, expect, it } from 'bun:test';
import { testEnvironment } from '../support/test-environment.js';

const applicationPort = '39123';

async function waitUntilListening(port: string): Promise<Response> {
  const deadline = Date.now() + 15000;

  while (Date.now() < deadline) {
    try {
      return await fetch(`http://localhost:${port}/unmapped-route`);
    } catch {
      await Bun.sleep(200);
    }
  }

  throw new Error(`Application did not start listening on port ${port}`);
}

async function isListening(port: string): Promise<boolean> {
  try {
    await fetch(`http://localhost:${port}/unmapped-route`);

    return true;
  } catch {
    return false;
  }
}

describe('main', () => {
  it('starts the application on the configured port and stops it on sigterm', async () => {
    const applicationProcess = Bun.spawn(['bun', 'src/main.ts'], {
      env: { ...process.env, ...testEnvironment, PORT: applicationPort },
      stdout: 'ignore',
      stderr: 'ignore',
    });

    const response = await waitUntilListening(applicationPort);

    expect(response.status).toBe(404);

    applicationProcess.kill('SIGTERM');
    await applicationProcess.exited;

    expect(await isListening(applicationPort)).toBe(false);
  }, 30000);

  it('writes every log line as json, with the correlation id of the request and no amount', async () => {
    const applicationProcess = Bun.spawn(['bun', 'src/main.ts'], {
      env: {
        ...process.env,
        ...testEnvironment,
        PORT: applicationPort,
        LOG_LEVEL: 'info',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    await waitUntilListening(applicationPort);

    const base = `http://localhost:${applicationPort}`;
    const playerId = `player-${crypto.randomUUID()}`;
    const opened = (await (
      await fetch(`${base}/wallets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          playerId,
          initialBalance: { amount: '100.00', currency: 'BRL' },
        }),
      })
    ).json()) as { id: string };
    const externalTransactionId = `transaction-${crypto.randomUUID()}`;
    const submitted = (await (
      await fetch(`${base}/wagering/transactions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': `provider-a:${externalTransactionId}`,
          'x-correlation-id': 'log-correlation-1',
        },
        body: JSON.stringify({
          providerId: 'provider-a',
          externalTransactionId,
          playerId,
          walletId: opened.id,
          roundId: 'round-1',
          gameId: 'fortune-chimp',
          kind: 'BET',
          money: { amount: '37.00', currency: 'BRL' },
        }),
      })
    ).json()) as { transactionId: string };

    applicationProcess.kill('SIGTERM');
    await applicationProcess.exited;

    const output = await new Response(applicationProcess.stdout).text();
    const lines = output
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const correlated = lines.filter(
      (line) => line['correlationId'] === 'log-correlation-1',
    );

    expect(lines.length).toBeGreaterThan(0);
    expect(correlated.map((line) => line['message'])).toEqual([
      'Wager transaction submitted',
      'HTTP request finished',
    ]);
    expect(correlated[0]).toMatchObject({
      transactionId: submitted.transactionId,
      walletId: opened.id,
      providerId: 'provider-a',
      status: 'PROCESSED',
      channel: 'http',
    });
    expect(correlated[1]).toMatchObject({
      method: 'POST',
      path: '/wagering/transactions',
      statusCode: 200,
    });
    expect(output).not.toContain('37.00');
  }, 30000);

  it('refuses to start and explains the problem when the configuration is invalid', async () => {
    const applicationProcess = Bun.spawn(['bun', 'src/main.ts'], {
      env: {
        ...process.env,
        ...testEnvironment,
        PORT: applicationPort,
        POSTGRES_PORT: 'not-a-number',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    const exitCode = await applicationProcess.exited;
    const output =
      (await new Response(applicationProcess.stdout).text()) +
      (await new Response(applicationProcess.stderr).text());

    expect(exitCode).not.toBe(0);
    expect(output).toContain('Invalid environment configuration');
    expect(output).toContain('POSTGRES_PORT');
  }, 30000);

  it('refuses to start in production while authentication is disabled', async () => {
    const applicationProcess = Bun.spawn(['bun', 'src/main.ts'], {
      env: {
        ...process.env,
        ...testEnvironment,
        PORT: applicationPort,
        NODE_ENV: 'production',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    const exitCode = await applicationProcess.exited;
    const output =
      (await new Response(applicationProcess.stdout).text()) +
      (await new Response(applicationProcess.stderr).text());

    expect(exitCode).not.toBe(0);
    expect(output).toContain('AuthenticationDisabledInProductionError');
  }, 30000);

  it('warns at startup that authentication is disabled', async () => {
    const applicationProcess = Bun.spawn(['bun', 'src/main.ts'], {
      env: {
        ...process.env,
        ...testEnvironment,
        PORT: applicationPort,
        LOG_LEVEL: 'info',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    await waitUntilListening(applicationPort);
    applicationProcess.kill('SIGTERM');
    await applicationProcess.exited;

    const output =
      (await new Response(applicationProcess.stdout).text()) +
      (await new Response(applicationProcess.stderr).text());

    expect(output).toContain(
      'Authentication is disabled: every request is treated as a trusted caller',
    );
  }, 30000);
});
