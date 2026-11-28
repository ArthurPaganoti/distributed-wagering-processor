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
