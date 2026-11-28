# Observabilidade

A seção 12 do desafio pede logs estruturados em JSON com `correlationId`, `messageId`,
`transactionId`, `walletId` e `providerId`, nenhum dado sensível nem payload financeiro completo
nos logs, métricas de transações por status, duplicatas, retries, DLQ, conflitos de lock, atraso da
outbox e latência, e health checks separados. Este documento explica como cada item foi feito.

## Logs em JSON

A API e o worker trocam o logger do Nest pelo `JsonLogger` (`infrastructure/observability/`) logo
ao subir, com `bufferLogs`, então até os logs de inicialização saem em JSON. Cada log é uma linha:

```json
{"time":"2026-11-28T19:55:26.048Z","level":"info","context":"PrometheusTelemetry","correlationId":"probe-correlation-2","transactionId":"01a223ba-0fc4-7730-bcbc-0a4f75210957","walletId":"01a223ba-0f9d-710b-b4cc-7fb9ee71d98e","providerId":"provider-a","kind":"BET","status":"PROCESSED","channel":"http","durationMilliseconds":28,"message":"Wager transaction submitted"}
```

| Campo | De onde vem |
|---|---|
| `time`, `level`, `context`, `message` | Do próprio log |
| `correlationId` | Do header `x-correlation-id`, ou gerado; na fila, é o `messageId` |
| `messageId` | Da mensagem da fila |
| `transactionId`, `walletId`, `providerId` | Do log de cada transação submetida e do contexto da mensagem |
| `kind`, `status`, `failureCode`, `channel`, `duplicate`, `durationMilliseconds` | Do log de cada transação submetida |
| `method`, `path`, `statusCode`, `durationMilliseconds` | Do log de cada requisição HTTP terminada |
| `reason`, `queueMessageId`, `count` | Dos avisos do consumidor, como retry e DLQ |

O `LOG_LEVEL` define o nível mínimo: `fatal`, `error`, `warn`, `info`, `debug` ou `trace`. A
variável existia desde o começo, mas só passou a valer com o `JsonLogger`. O stack trace só entra
nos níveis de erro.

### O contexto dos logs

Para todo log de uma requisição ou de uma mensagem levar os mesmos ids sem passá-los de mão em
mão, há um contexto por requisição e por mensagem, feito com o `AsyncLocalStorage` do Node e
escondido atrás da porta `LogContextPort` (`src/shared/application/ports/`):

- o middleware do correlation id abre o contexto com o `correlationId`, e o resto da requisição
  roda dentro dele;
- o consumidor da fila abre o contexto com o `messageId`, o `correlationId`, o `providerId` e o
  `walletId` de cada mensagem.

O `JsonLogger` junta os campos do contexto em toda linha. Um campo que o próprio log traz vence o
do contexto.

### Nada sensível

O logger só escreve os campos de uma lista fechada (`loggedFieldNames`). Qualquer outro campo de um
log estruturado é descartado, então um corpo de pedido, a mensagem inteira da fila, um token ou um
valor de dinheiro nunca chegam ao log, mesmo que alguém os passe por engano. O log de cada transação
leva os ids, o tipo, o estado, o código e a duração, e não leva o valor da aposta. O log de cada
requisição leva o caminho sem a query, porque a query pode ter o cursor.

A exceção é o aviso de [divergência na reconciliação](reconciliation.md#divergência), que leva os
dois saldos no texto da mensagem. Sem eles, o aviso não serviria para investigar.

Os testes conferem isso de verdade: o end-to-end da API e o do worker procuram o valor da aposta na
saída do processo e não encontram, e o último cenário lê todas as linhas de log das três APIs e dos
workers e confere que toda linha é JSON e que nenhuma tem um campo de dinheiro ou de corpo.

## Métricas

As métricas usam o `prom-client` e ficam em `GET /metrics`, no formato texto do Prometheus, na API
e no worker. Cada processo expõe as suas, e somar as instâncias é trabalho de quem coleta.

| Métrica | Tipo | Quem conta | O que é |
|---|---|---|---|
| `wagering_transactions_total{channel,kind,status}` | Contador | Submissão | Transações novas, pela API (`http`) ou pela fila (`queue`), com o estado em que terminaram |
| `wagering_transaction_processing_seconds{channel}` | Histograma | Submissão | Do começo da submissão até o fim da transação SQL |
| `wagering_duplicates_total{type}` | Contador | Submissão | `idempotent_replay`, a mesma chave de novo, e `inbox_redelivery`, a mesma mensagem de novo |
| `wagering_retries_total{source}` | Contador | Consumidor, publisher e worker de pendentes | `queue`, `outbox` e `pending_reference` |
| `wagering_dead_letter_messages_total{reason}` | Contador | Consumidor | Mensagens mandadas para a DLQ, com o motivo |
| `wagering_lock_conflicts_total{code}` | Contador | Submissão | `concurrent_wallet_update` e `database_lock` |
| `outbox_publication_lag_seconds` | Histograma | Publisher | Do evento gravado na outbox até a publicação |
| `outbox_pending_events` | Gauge | Worker, consultando o banco | Eventos ainda não publicados |
| `outbox_oldest_pending_event_age_seconds` | Gauge | Worker, consultando o banco | A idade do evento pendente mais antigo, zero quando nada espera |
| `wallet_reconciliations_total{result}` e `wallet_reconciliation_divergences_total` | Contador | Reconciliação | Explicadas em [reconciliação](reconciliation.md#métricas) |
| `process_*` e `nodejs_*` | Vários | `prom-client` | Memória, CPU e event loop do processo |

Uma duplicata conta só em `wagering_duplicates_total`, e não de novo em
`wagering_transactions_total`. Assim, a soma das transações por estado é o número de transações de
verdade.

Um contador com rótulos só aparece no `/metrics` depois do primeiro incremento. Por isso, os que têm
rótulos conhecidos começam em zero: cada tipo de duplicata, cada origem de retry e cada código de
conflito de lock. Assim, um painel ou um alerta vê o zero, em vez de uma métrica ausente. Os motivos
da DLQ e os estados das transações aparecem a partir da primeira ocorrência, porque são abertos ou
dependem da combinação de canal, tipo e estado. Achei esse problema no passo a passo do desafio
contra a API rodando, que não encontrou as métricas de DLQ e de conflito de lock antes de qualquer
ocorrência.

### O atraso da outbox

São duas medidas, porque respondem a perguntas diferentes:

- `outbox_publication_lag_seconds` diz quanto os eventos que saíram esperaram. É medido pelo
  publisher na hora da publicação.
- `outbox_oldest_pending_event_age_seconds` diz se algo está parado agora. Ela é consultada no banco
  a cada coleta, então sobe mesmo que nenhum publisher esteja rodando, que é justamente quando ela
  importa. Se o banco não responder, ela mantém o último valor, em vez de quebrar o `/metrics`
  inteiro.

### Conflitos de lock

A estratégia é lock pessimista por wallet: quem chega depois espera, e esperar não é conflito. Um
conflito é quando a espera dá errado. A tradução das falhas do banco passou a dizer o motivo: um
deadlock, um timeout de lock ou uma falha de serialização (`40P01`, `55P03`, `40001`) viram uma
falha passageira com o motivo `lock_conflict`, e o resto vira `connection`. A submissão conta cada
conflito em `wagering_lock_conflicts_total`, com `database_lock` ou `concurrent_wallet_update`.

Com a ordem dos locks que adotei, esses conflitos não deveriam acontecer. A métrica existe para
mostrar se algum dia acontecerem, e a contagem de cada tipo é provada nos testes de unidade da
submissão, com o erro forçado. Uma métrica do tempo de espera
pelo lock da wallet seria o próximo passo para ver wallets disputadas.

## Onde as métricas são contadas

Os casos de uso e o consumidor avisam a porta `TelemetryPort` (`src/shared/application/ports/`), com
métodos de negócio: transação submetida, retry agendado, mensagem na DLQ, conflito de lock, eventos
publicados. O adapter `PrometheusTelemetry` (`infrastructure/observability/`) transforma esses
avisos em métricas e escreve o log de cada transação. O domínio e os casos de uso não importam o
`prom-client` nem o logger.

| Alternativa | Por que não usei |
|---|---|
| Medir nos controllers e no poller | A API e a fila teriam que repetir a mesma conta, e as duplicatas só são conhecidas dentro do caso de uso |
| Um decorator ou interceptor do Nest | Funciona para HTTP, mas não para a fila nem para os workers |
| OpenTelemetry | O desafio deixa como opcional. O `prom-client` atende o que é pedido com menos peças |

## O worker com HTTP

O worker não tinha rota HTTP, mas as métricas do consumidor, do publisher e das pendentes saem
dele. Agora ele ouve numa porta própria, `WORKER_PORT` (padrão `3001`), só com `GET /metrics`,
`GET /health/live` e `GET /health/ready`. O readiness dele confere o Postgres e as filas, como na
API. No SIGTERM, o servidor HTTP fecha junto com o resto.

## Health checks

Continuam como estão em [health checks e documentação da API](health-and-api-documentation.md):
`/health/live` sem consultar nada e `/health/ready` com o Postgres e o SQS, agora na API e no
worker.

## Limitações

- **Os gauges da outbox consultam o banco a cada coleta.** São duas consultas pequenas, que usam o
  índice das pendentes, mas cada worker as faz. Com muitos workers, valeria expô-las de um só.
- **Não há métrica do tempo de espera pelo lock.** Explicado em [conflitos de lock](#conflitos-de-lock).
- **As métricas são por processo e começam em zero a cada reinício**, como em qualquer contador do
  Prometheus.

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/infrastructure/observability/json-logger.spec.ts` | O formato da linha, os níveis, os campos do contexto, a lista fechada de campos e o stack só nos erros |
| `tests/unit/infrastructure/observability/async-log-context.spec.ts` | O contexto atravessa o código assíncrono, se combina e não vaza entre requisições simultâneas |
| `tests/unit/infrastructure/observability/prometheus-telemetry.spec.ts` | Cada métrica, a duplicata contada à parte e o log sem valor |
| `tests/unit/infrastructure/observability/outbox-backlog-gauge.spec.ts` | O gauge mantém o último valor com o banco fora do ar |
| `tests/unit/modules/wagering/application/use-cases/submit-wager-transaction/submit-wager-transaction.use-case.spec.ts` | O canal, a duração, as duas duplicatas e os conflitos de lock |
| `tests/unit/modules/wagering/adapters/inbound/messaging/wager-transaction-consumer.spec.ts` | O contexto de cada mensagem, o retry e a DLQ |
| `tests/unit/shared/adapters/inbound/http/` | O contexto de cada requisição e o log do fim da requisição, sem a query |
| `tests/integration/observability/outbox-backlog-gauge.integration.spec.ts` | Os gauges da outbox com o Postgres |
| `tests/end-to-end/main.end-to-end.spec.ts` e `worker.end-to-end.spec.ts` | Os processos de verdade: toda linha é JSON, os ids estão lá, o valor da aposta não, e o worker responde as métricas e o health na própria porta |
| `tests/scenarios/api-scenarios.ts` | Nas três APIs e nos três workers: cada métrica sobe com a operação que a causa, o log da API leva o `correlationId` e o da fila leva o `messageId`, e todas as linhas de log de todos os processos são JSON e não trazem dinheiro |
