# Eventos de integração

Um evento de integração avisa o mundo de fora que algo aconteceu: uma transação foi processada,
rejeitada ou ficou esperando a referência, ou o saldo de uma wallet mudou. Os eventos são gravados
na outbox na mesma transação SQL da alteração e vão ser publicados na fila `wagering-events.fifo`
depois do commit.

## O envelope

A base fica em `src/core/domain/events/integration-event.ts`, porque os dois contextos usam. É uma
classe abstrata, `IntegrationEvent<T>`, com uma subclasse concreta por evento, como o desafio pede.

| Campo | O que guarda |
|---|---|
| `eventId` | Identificador único do evento. O consumidor usa esse campo para descartar duplicatas |
| `eventType` | O nome do evento, definido na própria subclasse |
| `version` | A versão do formato do `data`, também definida na subclasse |
| `aggregateId` | O id da wallet ou da transação que originou o evento |
| `correlationId` | Liga todos os eventos e logs de um mesmo pedido do provedor |
| `causationId` | O que causou o evento: o `messageId`, quando a transação veio da fila. Pela API, não existe |
| `occurredAt` | Quando aconteceu |
| `data` | Os dados do evento |

O `eventType` e a `version` ficam no tipo de cada evento, e não numa string solta onde o evento é
criado. Assim, não há como escrever o nome errado.

O construtor é protegido: um evento só nasce pela factory `from` da sua subclasse. O `toJSON`
devolve o envelope que vai para a outbox, com a data em ISO-8601 e uma cópia do `data`
(`structuredClone`), para que quem recebe o envelope não consiga alterar o evento. Quando não existe
`causationId`, o campo fica fora do envelope.

## Os quatro eventos

| Evento | Onde fica | Quando | Origem |
|---|---|---|---|
| `WalletBalanceChanged` | `wallet/domain/events/` | Só quando o saldo muda | A wallet e o lançamento do ledger |
| `WagerTransactionProcessed` | `wagering/domain/events/` | Toda transação aplicada, inclusive `LOSS` | Uma transação `PROCESSED` |
| `WagerTransactionRejected` | `wagering/domain/events/` | Rejeição por regra de negócio | Uma transação `REJECTED` |
| `WagerTransactionPendingReference` | `wagering/domain/events/` | Quando a referência ainda não chegou | Uma transação `PENDING_REFERENCE` |

Cada evento fica no contexto dono da informação. O `WalletBalanceChanged` é da wallet, e os outros
três são das apostas.

### Dados de cada evento

Os três eventos de transação levam os mesmos dados de identificação: `transactionId`, `providerId`,
`externalTransactionId`, `walletId`, `playerId`, `roundId`, `gameId`, `kind`, `money` e
`referenceExternalTransactionId`. Além disso:

| Evento | Dados a mais |
|---|---|
| `WagerTransactionProcessed` | `referenceTransactionId`, `balance` (o saldo observado) e `processedAt` |
| `WagerTransactionRejected` | `failureCode` e `balance`, quando existir |
| `WagerTransactionPendingReference` | Nada |

O `WalletBalanceChanged` leva os dados do modelo do desafio: `walletId`, `transactionId`,
`direction`, `money`, `balanceBefore`, `balanceAfter` e `walletVersion`.

## JSON estável

O desafio pede que o `data` seja JSON estável e versionável. Por isso:

- dinheiro vai sempre como `MoneyProps` (`{ "amount": "25.00", "currency": "BRL" }`), nunca como
  instância de `Money`;
- datas vão como texto ISO-8601;
- campos opcionais vão como `null`, e não somem do JSON. O formato de um evento nunca muda de uma
  publicação para outra.

Se o formato de um evento precisar mudar, a `version` sobe, e os consumidores sabem qual formato
esperar.

## O evento sempre bate com o estado

Cada factory confere a origem antes de criar o evento. Se a origem não servir, lança
`InvalidEventSourceError` (`INVALID_EVENT_SOURCE`), que é erro de programação:

| Evento | Conferência |
|---|---|
| `WalletBalanceChanged` | O lançamento é da mesma wallet e é a mudança mais recente dela (`walletVersion` igual à versão da wallet) |
| `WagerTransactionProcessed` | A transação está `PROCESSED` e tem o saldo observado e a hora gravados |
| `WagerTransactionRejected` | A transação está `REJECTED` e tem um código de negócio |
| `WagerTransactionPendingReference` | A transação está `PENDING_REFERENCE` |

Assim, não há como publicar "transação processada" para uma transação que foi rejeitada, nem um
`WalletBalanceChanged` com um saldo antigo.

## Na outbox

Cada evento vira uma `OutboxMessage` (`src/core/domain/outbox/`), criada pelo `enqueue`. O id da
mensagem é o `eventId`, e o `payload` é o envelope do `toJSON`, já como JSON simples.

| Método | O que faz |
|---|---|
| `isPending` | Diz se a mensagem ainda não foi publicada |
| `isDue` | Diz se ela está pendente e se a hora da próxima tentativa já chegou |
| `markPublished` | Registra quando foi publicada |
| `scheduleRetry` | Soma uma tentativa e agenda a próxima |

O intervalo entre tentativas começa em um segundo e dobra a cada falha, até o máximo de cinco
minutos. Publicar ou reagendar uma mensagem já publicada lança `OutboxMessageAlreadyPublishedError`
(`OUTBOX_MESSAGE_ALREADY_PUBLISHED`).

Que eventos cada resultado grava está em
[submissão de transação](wager-submission.md#eventos).

## Entrega

A publicação vai ser "pelo menos uma vez": se o processo morrer entre publicar e marcar como
publicado, o evento sai de novo. O consumidor descarta a duplicata pelo `eventId`. O publisher vai
usar o mesmo `eventId` como `MessageDeduplicationId` da fila de eventos, o que remove duplicatas
dentro da janela de cinco minutos do SQS FIFO.

## O que vem depois

A tabela `outbox_messages` está em [schema do banco](database-schema.md). O worker que publica os
eventos, com vários publishers ao mesmo tempo, chega num passo próprio.
