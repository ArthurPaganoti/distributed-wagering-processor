# Consumidor da fila

O worker lê a fila `wager-transactions.fifo` e manda cada mensagem para o mesmo caso de uso da API,
o `SubmitWagerTransactionUseCase`. As regras de negócio, a idempotência e o lock por wallet são os
mesmos da entrada HTTP. O que muda é a inbox, que descarta mensagens repetidas, e o que fazer com
cada tipo de erro.

## Um processo separado

O worker é um ponto de entrada próprio, o `src/worker.ts`. Ele monta o `WorkerModule`, que tem o
banco, a fila e os casos de uso, mas nenhuma rota HTTP. O mesmo processo também roda o
[publisher da outbox](outbox-publisher.md) e o [worker de pendentes](pending-references.md), e ouve
na porta `WORKER_PORT` só para `/metrics` e os health checks (veja
[observabilidade](observability.md#o-worker-com-http)).

Cada mensagem é processada dentro de um contexto de log com o `messageId`, o `providerId` e o
`walletId`, e o retry e a DLQ são contados em métricas. A API e o worker são processos separados,
saem do mesmo código e podem ter quantas instâncias forem precisas.

| Comando | O que faz |
|---|---|
| `bun run start:worker` | Sobe o worker |
| `bun run dev:worker` | Sobe o worker e reinicia a cada alteração |

Não usei Lambda nem um serviço à parte. Com o mesmo código, os dois pontos de entrada usam
exatamente o mesmo caso de uso, e o ambiente local continua simples.

## A mensagem

O formato é o do desafio:

```json
{
  "messageId": "msg-123",
  "type": "WagerTransactionRequested",
  "occurredAt": "2026-07-29T15:00:00.000Z",
  "data": {
    "providerId": "provider-a",
    "externalTransactionId": "transaction-123",
    "idempotencyKey": "provider-a:transaction-123",
    "playerId": "0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1",
    "walletId": "0192f291-27dd-7d3f-8071-5f8685deef37",
    "roundId": "round-987",
    "gameId": "fortune-chimp",
    "kind": "BET",
    "money": { "amount": "25.00", "currency": "BRL" }
  }
}
```

O `data` passa pela mesma validação do corpo da API, com o `idempotencyKey` a mais. Campos a mais
são recusados, o valor precisa vir como texto, e o `OPENING` é recusado.

O `messageId` da mensagem vira o `correlationId` e o `causationId` dos eventos, porque a mensagem
não traz outro identificador do pedido.

A fila é tratada como canal interno confiável: não há token. O `providerId` da mensagem passa pelas
mesmas regras de domínio da API (veja [autenticação](authentication.md#canal-sqs)).

## Inbox

A inbox (`inbox_messages`) guarda cada mensagem recebida, por consumidor. Ela entra na mesma
transação SQL da transação de aposta, do saldo, do ledger e da outbox. O caso de uso faz, nesta
ordem:

1. `INSERT` na inbox com `ON CONFLICT DO NOTHING`.
2. Se a mensagem já existia, compara o hash. Hash igual é uma entrega repetida: a resposta é o
   resultado gravado, e nada muda. Hash diferente é `INBOX_MESSAGE_CONFLICT`.
3. Se é nova, segue o fluxo da [submissão](wager-submission.md): trava a wallet, faz o claim da
   idempotency key, aplica as regras e grava tudo.
4. Marca a mensagem como processada.
5. `COMMIT`.

Como a inbox não tem chave estrangeira, gravá-la antes de travar a wallet não cria o deadlock
explicado em [ordem dos locks](wager-submission.md#a-ordem-dos-locks). Duas entregas da mesma
mensagem ao mesmo tempo fazem a segunda esperar a primeira no `INSERT`; depois do commit, ela vê
a mensagem e não processa de novo.

O hash da inbox é o SHA-256 do JSON canônico da mensagem inteira: chaves em ordem alfabética e o
valor normalizado com duas casas. Assim, a mesma mensagem com espaços diferentes ou com os campos em
outra ordem não vira conflito. Comecei com o hash do texto cru, e um teste à mão mostrou o problema.

A inbox e o idempotency key são duas barreiras diferentes. A inbox descarta a mesma mensagem
entregue de novo. O idempotency key descarta a mesma operação, mesmo que ela venha em mensagens
diferentes ou uma pela fila e outra pela API.

## O que acontece com cada mensagem

| Situação | O que o worker faz | Por quê |
|---|---|---|
| Processada, rejeitada por regra de negócio ou esperando a referência | Apaga da fila (ack) | O resultado está gravado. A que espera a referência é tentada de novo pelo worker de pendentes, sem precisar da mensagem |
| Entrega repetida | Apaga da fila | A inbox mostra que ela já foi processada |
| Mensagem inválida, conflito, wallet inexistente, `AMOUNT_OUT_OF_RANGE`, `INBOX_MESSAGE_CONFLICT` | Manda para a DLQ na hora, com o motivo | Tentar de novo nunca vai dar certo, e sem a DLQ a mensagem sumiria sem registro |
| Falha passageira (`TEMPORARILY_UNAVAILABLE`, `CONCURRENT_WALLET_UPDATE`) ou erro inesperado | Devolve para a fila com backoff | Pode dar certo na próxima tentativa |
| Falha passageira ou erro inesperado na última tentativa | Grava a transação como `FAILED` e manda para a DLQ | Esgotou o limite; a falha fica auditável |

O ack só acontece depois do `COMMIT`, porque o caso de uso só responde depois dele. Se o worker
morrer entre o commit e o ack, a mensagem volta para a fila quando a visibilidade acabar, a inbox
reconhece a entrega repetida e o worker só apaga a mensagem.

A mensagem vai para a DLQ com o atributo `failureReason`, que tem o código do erro. O próprio worker
manda para a DLQ e depois apaga da fila principal. Se o processo morrer entre os dois, a mensagem
volta e é mandada de novo; a DLQ pode ter uma cópia a mais, o que é seguro.

### Retry e limite de tentativas

O backoff é exponencial: 1, 2, 4 e 8 segundos, até o máximo de 300. A conta fica numa função só,
`exponentialBackoffDelay` (`src/shared/domain/retry/`), que a outbox também usa. O worker muda a visibilidade da
mensagem (`ChangeMessageVisibility`), e o SQS a entrega de novo depois desse tempo.

O limite é de 5 entregas, o mesmo `maxReceiveCount` da DLQ configurada na fila. Na quinta, o worker
desiste: tenta gravar a transação como `FAILED` e manda a mensagem para a DLQ. Escolhi 5 porque
cobre uma queda curta do banco (cerca de 15 segundos somando os intervalos) sem prender uma
mensagem quebrada por muito tempo.

A transação `FAILED` é gravada com a inbox, numa transação SQL própria. Depois disso, uma entrega
repetida da mesma mensagem é reconhecida pela inbox, e um pedido pela API com a mesma chave devolve
o `FAILED`. Se o banco ainda estiver fora do ar, não há como gravar: a mensagem vai para a DLQ sem a
transação `FAILED`, e o motivo fica no atributo dela. Se o próprio worker não conseguir mandar para
a DLQ, a redrive policy da fila manda depois da quinta entrega.

O `FAILED` não gera evento: os eventos mínimos do desafio não incluem esse caso.

## SIGTERM

No SIGTERM ou no SIGINT, o worker:

1. para de pedir mensagens novas e cancela a espera do long polling;
2. termina a mensagem que está processando, com o ack;
3. devolve as outras mensagens do lote para a fila (`ChangeMessageVisibility` com zero), para outro
   worker pegar na hora;
4. para o publisher da outbox e o worker de pendentes depois da rodada em andamento de cada um;
5. fecha o banco e a fila e sai com o código 0.

Uma mensagem nunca é cortada no meio: ou ela termina, ou volta para a fila sem efeito.

## Concorrência

Cada worker processa um lote por vez, uma mensagem de cada vez, na ordem em que o SQS entrega. Vários
workers rodam juntos. A ordem dentro de um `MessageGroupId` é garantida pelo SQS FIFO, mas isso é só
otimização: a correção vem do banco, com o lock por wallet, a inbox e o idempotency key, como o
desafio pede.

## Configuração

| Variável | Padrão | O que é |
|---|---|---|
| `SQS_MAXIMUM_RECEIVE_COUNT` | `5` | Limite de entregas. O compose usa o mesmo valor na DLQ |
| `SQS_RETRY_BASE_DELAY_SECONDS` | `1` | O primeiro intervalo do backoff |
| `SQS_WAIT_TIME_SECONDS` | `20` | Quanto tempo o long polling espera por mensagens |

## Onde cada peça fica

| Peça | Pasta |
|---|---|
| `InboxMessage` | `src/integration/domain/inbox/` |
| `InboxRepositoryPort` | `src/integration/application/ports/` |
| Tipos comuns da fila (`QueueMessageHandler`, `QueueDecision`) | `src/shared/adapters/inbound/messaging/` |
| Mensagem e consumidor | `src/modules/wagering/adapters/inbound/messaging/` |
| `RecordWagerTransactionFailureUseCase` | `src/modules/wagering/application/use-cases/` |
| `SqsQueuePoller` | `infrastructure/messaging/` |
| Inbox no banco | `infrastructure/database/` (record, mapper e repositório) |
| Ponto de entrada | `src/worker.ts` e `src/composition/worker.module.ts` |

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/modules/wagering/adapters/inbound/messaging/` | A leitura da mensagem e cada decisão do consumidor, inclusive o backoff e o limite |
| `tests/unit/integration/application/queue-delivery.spec.ts` | A inbox no caso de uso e a gravação do `FAILED` |
| `tests/integration/messaging/wager-transaction-worker.integration.spec.ts` | O worker com filas temporárias no MiniStack e o Postgres: ack, entrega repetida, morte entre o commit e o ack, DLQ, retry, `FAILED` e parada |
| `tests/end-to-end/worker.end-to-end.spec.ts` | O `src/worker.ts` como processo de verdade: consome a fila, publica os eventos, sai com 0 no SIGTERM e recusa subir com configuração inválida |
| `tests/scenarios/api-scenarios.ts` | Três workers e três APIs juntos, explicado em [testes](testing.md) |
