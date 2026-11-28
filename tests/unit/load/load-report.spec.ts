import { describe, expect, it } from 'bun:test';
import {
  isCorrect,
  type LoadTestReport,
  renderLoadTestReport,
} from '../../load/load-report.js';

const latency = {
  count: 10,
  p50: 12.34,
  p95: 45.6,
  p99: 78.9,
  maximum: 99,
  mean: 20,
};

const report: LoadTestReport = {
  environment: {
    startedAt: '2026-11-28T20:00:00.000Z',
    operatingSystem: 'Linux 7',
    cpuModel: 'Some CPU',
    cpuCores: 8,
    memoryGigabytes: 23.25,
    bunVersion: '1.4.5',
    postgresVersion: '18.6',
    apiInstances: 3,
    workers: 3,
    concurrency: 32,
    phaseDurationSeconds: 15,
    wallets: 200,
    queueMessages: 2000,
  },
  phases: [
    {
      name: 'Wallets distribuídas',
      requests: 1000,
      durationSeconds: 10,
      throughputPerSecond: 100,
      latency,
      statusCounts: { '422': 5, '200': 995 },
      idempotentReplays: 0,
      errorRate: 0.001,
    },
  ],
  queue: {
    messages: 2000,
    applied: 2000,
    durationSeconds: 20,
    throughputPerSecond: 100,
    latency,
  },
  conflicts: {
    lockConflicts: 0,
    conflictResponses: 1,
    unavailableResponses: 2,
    maximumSessionsWaitingForLock: 7,
    meanSessionsWaitingForLock: 2.5,
  },
  outboxLag: {
    events: 3000,
    pendingAtEnd: 0,
    consumedByDownstream: 2990,
    latency,
  },
  correctness: {
    walletsReconciled: 201,
    divergentWallets: 0,
    ledgerMismatches: 0,
    negativeBalances: 0,
    transactionsWithSeveralEntries: 0,
  },
};

describe('renderLoadTestReport', () => {
  const rendered = renderLoadTestReport(report);

  it('describes the environment of the run', () => {
    expect(rendered).toContain('Rodado em 2026-11-28T20:00:00.000Z.');
    expect(rendered).toContain('| CPU | Some CPU, 8 núcleos |');
    expect(rendered).toContain('| Memória | 23.3 GB |');
    expect(rendered).toContain('| Clientes simultâneos | 32 |');
  });

  it('shows each phase with throughput, percentiles, error rate, sorted statuses and replays', () => {
    expect(rendered).toContain(
      '| Wallets distribuídas | 1000 | 100.0 | 12.3 | 45.6 | 78.9 | 99.0 | 0.10% | 200: 995, 422: 5 | 0 |',
    );
  });

  it('shows the queue, the outbox lag and the concurrency conflicts', () => {
    expect(rendered).toContain(
      '2000 de 2000 mensagens aplicadas em 20.0 s, 100.0 mensagens por segundo.',
    );
    expect(rendered).toContain(
      '3000 eventos da rodada, 0 ainda pendentes no fim, 2990 recebidos pelo consumidor da fila de eventos.',
    );
    expect(rendered).toContain('| Respostas 503 | 2 |');
    expect(rendered).toContain(
      '| Conexões esperando lock no Postgres, pico | 7 |',
    );
  });

  it('says that no invariant broke when the correctness checks pass', () => {
    expect(rendered).toContain('Nenhuma invariante foi quebrada pela carga.');
  });

  it('warns when the load broke an invariant', () => {
    const broken = renderLoadTestReport({
      ...report,
      correctness: { ...report.correctness, divergentWallets: 1 },
    });

    expect(broken).toContain('ATENÇÃO: a carga quebrou alguma invariante.');
  });
});

describe('isCorrect', () => {
  it.each([
    ['divergentWallets'],
    ['ledgerMismatches'],
    ['negativeBalances'],
    ['transactionsWithSeveralEntries'],
  ] as const)('fails when %s is not zero', (field) => {
    expect(isCorrect({ ...report.correctness, [field]: 1 })).toBe(false);
  });

  it('passes when every check is zero', () => {
    expect(isCorrect(report.correctness)).toBe(true);
  });
});
