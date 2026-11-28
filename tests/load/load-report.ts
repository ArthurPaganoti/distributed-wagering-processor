import type { LatencySummary, PhaseSummary } from './load-statistics.js';

export interface LoadEnvironment {
  readonly startedAt: string;
  readonly operatingSystem: string;
  readonly cpuModel: string;
  readonly cpuCores: number;
  readonly memoryGigabytes: number;
  readonly bunVersion: string;
  readonly postgresVersion: string;
  readonly apiInstances: number;
  readonly workers: number;
  readonly concurrency: number;
  readonly phaseDurationSeconds: number;
  readonly wallets: number;
  readonly queueMessages: number;
}

export interface QueueResult {
  readonly messages: number;
  readonly applied: number;
  readonly durationSeconds: number;
  readonly throughputPerSecond: number;
  readonly latency: LatencySummary;
}

export interface ConcurrencyConflicts {
  readonly lockConflicts: number;
  readonly conflictResponses: number;
  readonly unavailableResponses: number;
  readonly maximumSessionsWaitingForLock: number;
  readonly meanSessionsWaitingForLock: number;
}

export interface OutboxLag {
  readonly events: number;
  readonly pendingAtEnd: number;
  readonly consumedByDownstream: number;
  readonly latency: LatencySummary;
}

export interface CorrectnessResult {
  readonly walletsReconciled: number;
  readonly divergentWallets: number;
  readonly ledgerMismatches: number;
  readonly negativeBalances: number;
  readonly transactionsWithSeveralEntries: number;
}

export interface LoadTestReport {
  readonly environment: LoadEnvironment;
  readonly phases: readonly PhaseSummary[];
  readonly queue: QueueResult;
  readonly conflicts: ConcurrencyConflicts;
  readonly outboxLag: OutboxLag;
  readonly correctness: CorrectnessResult;
}

const oneDecimal = 1;
const percentDigits = 2;
const percentScale = 100;

function decimal(value: number): string {
  return value.toFixed(oneDecimal);
}

function percent(rate: number): string {
  return `${(rate * percentScale).toFixed(percentDigits)}%`;
}

function statusesOf(phase: PhaseSummary): string {
  return Object.entries(phase.statusCounts)
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([status, count]) => `${status}: ${String(count)}`)
    .join(', ');
}

function latencyRow(label: string, latency: LatencySummary): string {
  return `| ${label} | ${String(latency.count)} | ${decimal(latency.p50)} | ${decimal(latency.p95)} | ${decimal(latency.p99)} | ${decimal(latency.maximum)} |`;
}

export function isCorrect(correctness: CorrectnessResult): boolean {
  return (
    correctness.divergentWallets === 0 &&
    correctness.ledgerMismatches === 0 &&
    correctness.negativeBalances === 0 &&
    correctness.transactionsWithSeveralEntries === 0
  );
}

export function renderLoadTestReport(report: LoadTestReport): string {
  const { environment, queue, conflicts, outboxLag, correctness } = report;

  const lines = [
    '# Resultado do teste de carga',
    '',
    `Rodado em ${environment.startedAt}.`,
    '',
    '## Ambiente',
    '',
    '| Item | Valor |',
    '|---|---|',
    `| Sistema | ${environment.operatingSystem} |`,
    `| CPU | ${environment.cpuModel}, ${String(environment.cpuCores)} núcleos |`,
    `| Memória | ${decimal(environment.memoryGigabytes)} GB |`,
    `| Bun | ${environment.bunVersion} |`,
    `| PostgreSQL | ${environment.postgresVersion} |`,
    `| Instâncias da API | ${String(environment.apiInstances)} |`,
    `| Workers | ${String(environment.workers)} |`,
    `| Clientes simultâneos | ${String(environment.concurrency)} |`,
    `| Duração de cada fase HTTP | ${String(environment.phaseDurationSeconds)} s |`,
    `| Wallets | ${String(environment.wallets)} |`,
    `| Mensagens na fila | ${String(environment.queueMessages)} |`,
    '',
    '## Fases HTTP',
    '',
    '| Fase | Requisições | Vazão (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Máximo (ms) | Erros | Status | Replays |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...report.phases.map(
      (phase) =>
        `| ${phase.name} | ${String(phase.requests)} | ${decimal(phase.throughputPerSecond)} | ${decimal(phase.latency.p50)} | ${decimal(phase.latency.p95)} | ${decimal(phase.latency.p99)} | ${decimal(phase.latency.maximum)} | ${percent(phase.errorRate)} | ${statusesOf(phase)} | ${String(phase.idempotentReplays)} |`,
    ),
    '',
    '## Fila',
    '',
    `${String(queue.applied)} de ${String(queue.messages)} mensagens aplicadas em ${decimal(queue.durationSeconds)} s, ${decimal(queue.throughputPerSecond)} mensagens por segundo.`,
    '',
    '| Medida | Amostras | p50 (ms) | p95 (ms) | p99 (ms) | Máximo (ms) |',
    '|---|---|---|---|---|---|',
    latencyRow('Do envio até aplicada', queue.latency),
    '',
    '## Atraso da outbox',
    '',
    `${String(outboxLag.events)} eventos da rodada, ${String(outboxLag.pendingAtEnd)} ainda pendentes no fim, ${String(outboxLag.consumedByDownstream)} recebidos pelo consumidor da fila de eventos.`,
    '',
    '| Medida | Eventos | p50 (ms) | p95 (ms) | p99 (ms) | Máximo (ms) |',
    '|---|---|---|---|---|---|',
    latencyRow('Da gravação até a publicação', outboxLag.latency),
    '',
    '## Conflitos de concorrência',
    '',
    '| Medida | Valor |',
    '|---|---|',
    `| Conflitos de lock contados pelas APIs e pelos workers | ${String(conflicts.lockConflicts)} |`,
    `| Respostas 409 | ${String(conflicts.conflictResponses)} |`,
    `| Respostas 503 | ${String(conflicts.unavailableResponses)} |`,
    `| Conexões esperando lock no Postgres, pico | ${String(conflicts.maximumSessionsWaitingForLock)} |`,
    `| Conexões esperando lock no Postgres, média | ${decimal(conflicts.meanSessionsWaitingForLock)} |`,
    '',
    '## Correção depois da carga',
    '',
    '| Verificação | Resultado |',
    '|---|---|',
    `| Wallets reconciliadas pela API | ${String(correctness.walletsReconciled)} |`,
    `| Wallets divergentes | ${String(correctness.divergentWallets)} |`,
    `| Wallets cujo saldo não bate com o ledger | ${String(correctness.ledgerMismatches)} |`,
    `| Saldos negativos | ${String(correctness.negativeBalances)} |`,
    `| Transações com mais de um lançamento | ${String(correctness.transactionsWithSeveralEntries)} |`,
    '',
    isCorrect(correctness)
      ? 'Nenhuma invariante foi quebrada pela carga.'
      : 'ATENÇÃO: a carga quebrou alguma invariante.',
    '',
  ];

  return lines.join('\n');
}
