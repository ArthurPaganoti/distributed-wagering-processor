# Distributed Wagering Processor

> Processar apostas de vários provedores de jogos sem perder dinheiro, sem cobrar duas vezes e sem
> deixar saldo negativo, mesmo com várias instâncias rodando ao mesmo tempo.

## Objetivo

Este serviço é o ponto onde o dinheiro dos jogadores de fato se move. Os provedores de jogos mandam
cada operação de uma rodada: uma aposta, um ganho, uma perda, um reembolso ou o desfazimento de uma
operação anterior. O serviço aplica cada operação na carteira do jogador, a wallet, e guarda o
histórico de tudo o que aconteceu.

O que entendi do problema, de forma simples:

- **O mesmo pedido pode chegar mais de uma vez.** Um provedor reenvia quando não recebe a resposta,
  e uma fila entrega a mesma mensagem de novo. O serviço precisa reconhecer a repetição e devolver o
  mesmo resultado, sem mexer no saldo outra vez.
- **Pedidos da mesma wallet chegam juntos, em instâncias diferentes.** Duas apostas de `80.00` numa
  wallet com `100.00` não podem passar as duas.
- **As operações chegam fora de ordem.** Um ganho pode chegar antes da aposta a que ele se refere.
  O serviço guarda o ganho e o aplica quando a aposta chegar.
- **Todo centavo precisa ser explicado.** Cada mudança de saldo vira um lançamento num ledger que
  nunca muda, e o saldo da wallet sempre bate com a soma desse ledger.
- **Outros sistemas precisam saber o que aconteceu.** Cada resultado vira um evento numa fila, e o
  evento só sai se a operação foi gravada de verdade.

As operações entram de dois jeitos, por HTTP e por uma fila SQS, e os dois caminhos usam exatamente
a mesma regra.

## Diagramas

### Visão geral

```mermaid
flowchart LR
    Provider["Provedor de jogos"] -->|HTTP| Api["API<br/>(várias instâncias)"]
    Provider -->|SQS| TransactionsQueue["Fila wager-transactions.fifo"]
    TransactionsQueue --> Worker["Worker<br/>(várias instâncias)"]
    TransactionsQueue -.->|depois de 5 tentativas| DeadLetterQueue["Fila de mensagens mortas"]

    Api --> Database[("PostgreSQL<br/>wallets, ledger, transações,<br/>inbox e outbox")]
    Worker --> Database

    Worker -->|publica a outbox| EventsQueue["Fila wagering-events.fifo"]
    EventsQueue --> Downstream["Outros sistemas"]
```

### Uma operação, do pedido à resposta

Tudo o que muda dinheiro acontece numa única transação do banco: ou tudo é gravado, ou nada é.

```mermaid
sequenceDiagram
    participant Provider as Provedor
    participant Api as API
    participant Database as PostgreSQL

    Provider->>Api: POST /wagering/transactions<br/>Idempotency-Key: provider-a:bet-123
    Api->>Database: BEGIN
    Api->>Database: Trava a wallet (FOR UPDATE)
    Api->>Database: Procura a idempotency key
    alt A chave já existe com o mesmo payload
        Database-->>Api: O resultado original
        Api->>Database: COMMIT
        Api-->>Provider: O mesmo resultado, com idempotentReplay true
    else A chave é nova
        Api->>Api: Aplica as regras do tipo e da referência
        Api->>Database: Grava a transação, o saldo novo,<br/>o lançamento do ledger e os eventos da outbox
        Api->>Database: COMMIT
        Api-->>Provider: 200, 202 ou 422, conforme o resultado
    end
```

### Os estados de uma operação

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PROCESSED: aplicada
    PENDING --> REJECTED: recusada por uma regra
    PENDING --> PENDING_REFERENCE: a referência ainda não chegou
    PENDING_REFERENCE --> PROCESSED: a referência chegou
    PENDING_REFERENCE --> REJECTED: a referência não chegou a tempo
    PENDING --> FAILED: a mensagem da fila esgotou as tentativas
    PROCESSED --> [*]
    REJECTED --> [*]
    FAILED --> [*]
```

### Do banco para a fila de eventos

Os eventos são gravados junto com a operação, na tabela da outbox, e um publisher os manda para a
fila depois. Assim, um evento nunca sai de uma operação que não foi gravada e nunca se perde.

```mermaid
flowchart LR
    Operation["Operação gravada<br/>no mesmo COMMIT"] --> Outbox[("outbox_messages")]
    Outbox -->|reserva com SKIP LOCKED| Publisher["Publisher<br/>(em cada worker)"]
    Publisher -->|SendMessageBatch| EventsQueue["wagering-events.fifo"]
    Publisher -->|marca como publicado| Outbox
    Publisher -.->|a fila falhou: tenta de novo com backoff| Outbox
```

## Tech Stack

| Tecnologia | Versão | Finalidade |
|---|---|---|
| Bun | 1.x | Runtime, gerenciador de pacotes e executor de testes |
| TypeScript | 6.0 | Linguagem, em modo estrito |
| NestJS | 12 | Injeção de dependência, rotas HTTP e ciclo de vida dos processos |
| PostgreSQL | 18.6 | Wallets, ledger, transações, inbox e outbox, com as garantias no próprio banco |
| MikroORM | 7.2 | Acesso ao banco e migrations |
| Amazon SQS (AWS SDK v3) | 3 | Fila de transações, fila de mensagens mortas e fila de eventos, todas FIFO |
| MiniStack | 1.5.40 | Emulador local do SQS |
| Zod | 4 | Validação da configuração, dos pedidos e das mensagens, e o schema do Swagger |
| Swagger (`@nestjs/swagger`) | 12 | Documentação interativa das rotas |
| prom-client | 15.1 | Métricas no formato do Prometheus |
| Docker Compose | - | Postgres e MiniStack locais e, no perfil `application`, a API e o worker |
| oxlint e Prettier | - | Lint e formatação |

## Arquitetura

O projeto segue a arquitetura hexagonal (ports and adapters), com as camadas do DDD dentro de cada
contexto de negócio. As regras de dinheiro ficam no centro e não sabem nada de banco, fila ou
framework. O banco, as filas e as métricas ficam nas bordas e implementam as portas que o centro
define.

```
src/
  modules/
    wagering/
      domain/
      application/
      adapters/inbound/
      wagering.module.ts
    wallet/
      domain/
      application/
      adapters/inbound/
      wallet.module.ts
    operations/
  shared/
  integration/
  composition/
  main.ts
  worker.ts
infrastructure/
  database/
  messaging/
  observability/
  configuration/
tests/
  unit/
  integration/
  end-to-end/
  scenarios/
  load/
```

| Pasta | O que tem |
|---|---|
| `modules/wagering/` | As operações de aposta: regras de cada tipo, referências, submissão, o worker de pendentes, as rotas e o consumidor da fila |
| `modules/wallet/` | A wallet, o ledger, a reconciliação e as rotas de consulta |
| `modules/operations/` | Health checks e métricas |
| `shared/` | O pouco que todos os contextos usam, como o `Money` e a autenticação |
| `integration/` | A fronteira com outros sistemas: o envelope dos eventos, a outbox e a inbox |
| `composition/` | Os módulos raiz, que montam a API e o worker |
| `infrastructure/` | Os adapters de saída: PostgreSQL, SQS, configuração, logs e métricas |

A API (`main.ts`) e o worker (`worker.ts`) são dois processos saídos do mesmo código. O worker
consome a fila de transações, publica a outbox e tenta de novo as operações que esperam a
referência. Os dois podem ter quantas instâncias forem precisas.

O porquê de cada decisão está no [ARCHITECTURE.md](ARCHITECTURE.md), e a explicação de cada parte em
[docs/](docs/readme.md).

### Princípios

- **Uma transação do banco por operação.** O saldo, o lançamento do ledger, o resultado e os eventos
  entram no mesmo `COMMIT`. Não existe estado intermediário visível.
- **Lock pessimista por wallet.** Quem chega depois espera a vez, em vez de falhar e pedir para o
  provedor tentar de novo. Duas wallets diferentes nunca se esperam.
- **Idempotência por provedor.** A chave do pedido é única por provedor e guarda o hash do payload.
  A mesma chave com o mesmo payload devolve o resultado original; com outro payload, é um conflito.
- **Ledger imutável.** Um lançamento nunca é alterado nem apagado, e o banco proíbe as duas coisas.
  O saldo da wallet sempre bate com a soma do ledger, e uma rota confere isso.
- **Dinheiro nunca é `number`.** Os valores viajam como texto com duas casas (`"25.00"`), são
  calculados em centavos inteiros e gravados em `numeric(20,2)`.
- **O banco também protege.** Unicidade, saldo nunca negativo, versão que sobe de um em um e ledger
  sem alteração são garantidos por constraints e triggers, além do código.
- **Pelo menos uma vez, com deduplicação.** A fila pode repetir mensagens, e a inbox reconhece a
  repetição. A outbox pode publicar de novo, e o `eventId` permite descartar a cópia.
- **O status HTTP decide.** Cada situação tem um status próprio, então o provedor sabe se deve
  reenviar sem ler a mensagem.
- **Nada é corrigido em silêncio.** Uma divergência entre saldo e ledger é reportada, logada e
  contada em métrica, e nunca ajustada.
- **Controllers e consumidores só traduzem.** Eles validam a entrada, chamam o caso de uso e
  traduzem o resultado. As regras ficam no domínio.

## Getting Started

### Pré-requisitos

- [Bun](https://bun.sh) 1.x
- Docker com o Docker Compose

### 1. Clone o repositório

```bash
git clone https://github.com/ArthurPaganoti/distributed-wagering-processor.git
cd distributed-wagering-processor
bun install
```

### 2. Configure as variáveis de ambiente

Os valores do exemplo já funcionam localmente:

```bash
cp .env.example .env
```

As principais:

```env
PORT=3000
WORKER_PORT=3001
LOG_LEVEL=info
AUTH_MODE=disabled
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
AWS_ENDPOINT_URL=http://localhost:4566
WAGER_TRANSACTIONS_QUEUE=wager-transactions.fifo
WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE=wager-transactions-dlq.fifo
WAGERING_EVENTS_QUEUE=wagering-events.fifo
```

A aplicação confere todas as variáveis ao subir e, se alguma estiver errada, diz qual e por quê.
Todas estão explicadas em [configuração](docs/architecture/configuration.md).

### 3. Suba a infraestrutura com Docker

```bash
docker compose up -d --wait
```

| Serviço | Imagem | Porta |
|---|---|---|
| PostgreSQL | `postgres:18.6-alpine` | `5432` |
| MiniStack (SQS) | `ministackorg/ministack:1.5.40` | `4566` |
| Criação das filas | `amazon/aws-cli:2.42.1` | - |

O comando espera o PostgreSQL e o MiniStack ficarem prontos e cria as três filas.

### 4. Aplique as migrations

```bash
bun run migration:up
```

### 5. Suba a API e o worker

Em dois terminais:

```bash
bun run dev
```

```bash
bun run dev:worker
```

Para subir também a API e o worker no Docker, com as migrations aplicadas antes, use o perfil
`application` no lugar dos passos 3 a 5:

```bash
docker compose --profile application up -d --build --wait
```

### 6. Acesse

| Recurso | URL |
|---|---|
| API | `http://localhost:3000` |
| Swagger | `http://localhost:3000/docs` |
| Métricas da API | `http://localhost:3000/metrics` |
| Métricas e health do worker | `http://localhost:3001/metrics` e `http://localhost:3001/health/ready` |

### 7. Comandos

| Comando | O que faz |
|---|---|
| `bun run dev` | Sobe a API e reinicia a cada alteração |
| `bun run start` | Sobe a API |
| `bun run dev:worker` | Sobe o worker e reinicia a cada alteração |
| `bun run start:worker` | Sobe o worker |
| `bun run build` | Compila o projeto |
| `bun run typecheck` | Confere os tipos do TypeScript |
| `bun run lint` | Roda o lint |
| `bun run format` | Formata o código |
| `bun run test` | Testes de unidade |
| `bun run test:integration` | Testes de integração, com o PostgreSQL e o MiniStack de verdade |
| `bun run test:end-to-end` | A API e o worker inteiros, como processos |
| `bun run test:scenarios` | Três APIs e três workers contra todos os casos de sucesso e de erro, concorrência e quedas |
| `bun run test:load` | Teste de carga, com relatório de vazão, latência e correção |
| `bun run openapi:export` | Gera de novo a especificação OpenAPI |
| `bun run migration:create --name=nome` | Cria uma migration |
| `bun run migration:up` | Aplica as migrations pendentes |
| `bun run migration:down` | Desfaz a última migration |

Os testes de integração, end-to-end, de cenários e de carga precisam do
`docker compose up -d --wait` rodando antes. Os problemas mais comuns estão em
[setup](docs/guides/setup.md).

## API

Todas as rotas respondem JSON. Os valores de dinheiro são sempre texto com duas casas, como
`"25.00"`, e a moeda segue o ISO-4217. Toda requisição aceita o header `x-correlation-id`, que volta
na resposta e vai para os logs e os eventos; sem ele, a API gera um.

A autenticação está desligada (`AUTH_MODE=disabled`), mas cada rota já declara o scope que vai
exigir. O desenho completo está em [autenticação](docs/architecture/authentication.md).

---

### `POST /wallets` - Abrir uma wallet

Abre a wallet de um jogador numa moeda. Com saldo inicial maior que zero, grava junto uma operação
interna `OPENING` e o primeiro lançamento do ledger.

**Request:**

```json
{
  "playerId": "player-42",
  "initialBalance": { "amount": "100.00", "currency": "BRL" }
}
```

**Response (201):**

```json
{
  "id": "01a22401-4029-748c-a5ae-8a40ecbbcb3b",
  "playerId": "player-42",
  "balance": { "amount": "100.00", "currency": "BRL" },
  "version": 1
}
```

**Regras:**

- Cada jogador tem no máximo uma wallet por moeda. A segunda responde `409 WALLET_ALREADY_EXISTS`.
- O saldo inicial pode ser zero, mas não negativo.
- Scope: `wallets:write`.

---

### `POST /wagering/transactions` - Submeter uma operação

A rota principal. Aplica uma operação do provedor na wallet.

**Header obrigatório:** `Idempotency-Key`. O valor recomendado é
`{providerId}:{externalTransactionId}`.

**Request:**

```json
{
  "providerId": "provider-a",
  "externalTransactionId": "bet-123",
  "playerId": "player-42",
  "walletId": "01a22401-4029-748c-a5ae-8a40ecbbcb3b",
  "roundId": "round-987",
  "gameId": "fortune-chimp",
  "kind": "BET",
  "money": { "amount": "25.00", "currency": "BRL" }
}
```

**Response (200):**

```json
{
  "transactionId": "01a22401-4062-73f1-aa34-67e80fd016d2",
  "status": "PROCESSED",
  "balance": { "amount": "75.00", "currency": "BRL" },
  "failureCode": null,
  "idempotentReplay": false
}
```

**Tipos de operação:**

| `kind` | Referência | Pode referenciar | Efeito no saldo |
|---|---|---|---|
| `BET` | Não aceita | - | Débito |
| `WIN` | Opcional | `BET` | Crédito |
| `LOSS` | Opcional | `BET` | Nenhum |
| `REFUND` | Obrigatória | `BET` | Crédito |
| `ROLLBACK` | Obrigatória | `BET`, `WIN` ou `REFUND` | O inverso da referência |

A referência vai no campo `referenceExternalTransactionId`, com o `externalTransactionId` da
operação referenciada, que precisa ser do mesmo provedor, jogador, wallet e rodada. Uma operação só
pode ser revertida uma vez.

**O que cada status significa:**

| Status | Situação | Reenviar? |
|---|---|---|
| `200` | Processada (`PROCESSED`). Também é a resposta de um replay | Não precisa; reenviar devolve o mesmo resultado |
| `202` | Aceita, esperando a referência chegar (`PENDING_REFERENCE`) | Não precisa; o worker tenta de novo sozinho |
| `400` | Pedido inválido, como sem `Idempotency-Key` ou com o valor como número | Não; corrija o pedido |
| `404` | A wallet não existe | Não |
| `409` | A chave já foi usada com outro payload, ou o `externalTransactionId` já veio com outra chave | Não; não é um replay |
| `422` | Recusada por regra de negócio (`REJECTED`), com o motivo em `failureCode` | Reenviar devolve a mesma recusa |
| `503` | Falha passageira do banco, com o header `Retry-After` | Sim, com a mesma chave |

Exemplo de recusa (`422`):

```json
{
  "transactionId": "01a22401-40c5-77fb-9031-fa75886c2b0a",
  "status": "REJECTED",
  "balance": { "amount": "115.00", "currency": "BRL" },
  "failureCode": "INSUFFICIENT_FUNDS",
  "idempotentReplay": false
}
```

Os motivos de recusa são `INSUFFICIENT_FUNDS`, `REVERSAL_WOULD_OVERDRAW`, `REFERENCE_NOT_FOUND`,
`REFERENCE_MISMATCH`, `REFERENCE_NOT_PROCESSED`, `INVALID_REFERENCE_KIND`, `ALREADY_REVERSED`,
`AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`, `WALLET_OWNER_MISMATCH` e `AMOUNT_OUT_OF_RANGE`, cada um
explicado em [transação de aposta](docs/architecture/wager-transaction.md#códigos-de-falha).

**Regras:**

- O pedido é processado uma vez só. Repetir a mesma chave com o mesmo payload devolve o resultado
  original, com `idempotentReplay: true`, e não mexe no saldo.
- Uma operação que referencia algo que ainda não chegou fica em `PENDING_REFERENCE`. O worker tenta
  de novo até 10 vezes, por cerca de 8 minutos e meio, e a aplica assim que a referência termina. Se
  a referência não chegar, a operação é recusada com `REFERENCE_NOT_FOUND`.
- Campos a mais são recusados, e o `OPENING` não pode ser enviado por um provedor.
- Scope: `wagering:write`.

> Explicação completa: [submissão de transação](docs/architecture/wager-submission.md)

---

### `GET /wagering/transactions/{transactionId}` - Consultar uma operação pelo id interno

Devolve a operação com o estado atual. Serve, por exemplo, para acompanhar uma operação que ficou
em `PENDING_REFERENCE`.

**Response (200):**

```json
{
  "id": "01a22401-4062-73f1-aa34-67e80fd016d2",
  "providerId": "provider-a",
  "externalTransactionId": "bet-123",
  "playerId": "player-42",
  "walletId": "01a22401-4029-748c-a5ae-8a40ecbbcb3b",
  "roundId": "round-987",
  "gameId": "fortune-chimp",
  "kind": "BET",
  "money": { "amount": "25.00", "currency": "BRL" },
  "referenceExternalTransactionId": null,
  "referenceTransactionId": null,
  "status": "PROCESSED",
  "failureCode": null,
  "balance": { "amount": "75.00", "currency": "BRL" },
  "createdAt": "2026-11-28T21:13:11.522Z",
  "processedAt": "2026-11-28T21:13:11.543Z"
}
```

O `balance` é o saldo da wallet no momento em que a operação foi aplicada. Um id que não é UUID
responde `400`, e um id que não existe, `404 TRANSACTION_NOT_FOUND`. Scope: `wagering:read`.

---

### `GET /providers/{providerId}/wagering/transactions/{externalTransactionId}` - Consultar uma operação pelo id do provedor

Devolve a mesma resposta da rota anterior, procurando pelo id que o provedor usou. É o jeito do
provedor descobrir o que aconteceu com uma operação cuja resposta ele não recebeu.

Com a autenticação ligada, o provedor do caminho precisa ser o provedor autenticado; senão, a
resposta é `403 AUTH_PROVIDER_MISMATCH`. Scope: `wagering:read`.

---

### `GET /wallets/{walletId}` - Consultar uma wallet

Devolve o saldo atual e a versão da wallet. A versão sobe um a cada mudança de saldo.

**Response (200):**

```json
{
  "id": "01a22401-4029-748c-a5ae-8a40ecbbcb3b",
  "playerId": "player-42",
  "balance": { "amount": "115.00", "currency": "BRL" },
  "version": 3
}
```

Scope: `wallets:read`.

---

### `GET /wallets/{walletId}/ledger` - Listar o ledger de uma wallet

Devolve os lançamentos do mais antigo para o mais novo, em páginas.

**Query:** `limit`, de 1 a 100, padrão 50, e `cursor`, o `nextCursor` da página anterior.

**Response (200):**

```json
{
  "items": [
    {
      "id": "01a22401-4078-75da-8c80-ecbfd6b1a156",
      "transactionId": "01a22401-4062-73f1-aa34-67e80fd016d2",
      "direction": "DEBIT",
      "money": { "amount": "25.00", "currency": "BRL" },
      "balanceBefore": { "amount": "100.00", "currency": "BRL" },
      "balanceAfter": { "amount": "75.00", "currency": "BRL" },
      "walletVersion": 2,
      "createdAt": "2026-11-28T21:13:11.543Z"
    }
  ],
  "nextCursor": "eyJhZnRlcldhbGxldFZlcnNpb24iOjJ9"
}
```

**Regras:**

- O cursor é estável: como os lançamentos nunca mudam, a mesma página volta sempre igual, e os
  lançamentos novos aparecem depois do último cursor.
- Na última página, `nextCursor` é `null`.
- Um cursor que a API não gerou responde `400 INVALID_CURSOR`.
- Scope: `wallets:read`.

---

### `POST /wallets/{walletId}/reconciliation` - Conferir o saldo com o ledger

Compara o saldo gravado com o saldo reconstruído pela soma do ledger, numa única leitura do banco e
sem travar a wallet.

**Response (200):**

```json
{
  "walletId": "01a22401-4029-748c-a5ae-8a40ecbbcb3b",
  "storedBalance": { "amount": "115.00", "currency": "BRL" },
  "calculatedBalance": { "amount": "115.00", "currency": "BRL" },
  "difference": { "amount": "0.00", "currency": "BRL" },
  "consistent": true,
  "checkedEntries": 3
}
```

**Regras:**

- Uma divergência também responde `200`, com `consistent: false` e a diferença com sinal. A
  conferência funcionou; o resultado é que a wallet diverge.
- Nada é corrigido. A divergência vai para o log e soma na métrica
  `wallet_reconciliation_divergences_total`.
- Scope: `reconciliation:run`.

> Explicação completa: [reconciliação](docs/architecture/reconciliation.md)

---

### `GET /health/live` e `GET /health/ready` - Health checks

O `live` diz se o processo está de pé, sem consultar nada. O `ready` consulta o PostgreSQL e
procura cada fila no SQS, com limite de dois segundos para cada verificação.

**Response (200) do `/health/ready`:**

```json
{
  "status": "ready",
  "dependencies": [
    { "dependency": "postgres", "status": "up" },
    { "dependency": "sqs", "status": "up" }
  ]
}
```

Se alguma dependência estiver fora, a resposta é `503`, com `not_ready` e o motivo. As duas rotas
são abertas e também existem no worker, na porta `3001`.

---

### `GET /metrics` - Métricas

As métricas da instância no formato do Prometheus: operações por canal, tipo e estado, latência,
duplicatas, retries, mensagens mortas, conflitos de lock, atraso da outbox e reconciliações. Rota
aberta, também no worker.

> Explicação completa: [observabilidade](docs/architecture/observability.md)

---

### Entrada pela fila

As mesmas operações podem chegar pela fila `wager-transactions.fifo`. O `data` passa pela mesma
validação e pelas mesmas regras da rota `POST /wagering/transactions`, com a `idempotencyKey` dentro
da mensagem:

```json
{
  "messageId": "message-123",
  "type": "WagerTransactionRequested",
  "occurredAt": "2026-11-28T15:00:00.000Z",
  "data": {
    "providerId": "provider-a",
    "externalTransactionId": "bet-123",
    "idempotencyKey": "provider-a:bet-123",
    "playerId": "player-42",
    "walletId": "01a22401-4029-748c-a5ae-8a40ecbbcb3b",
    "roundId": "round-987",
    "gameId": "fortune-chimp",
    "kind": "BET",
    "money": { "amount": "25.00", "currency": "BRL" }
  }
}
```

Uma mensagem repetida é reconhecida pela inbox e não é aplicada de novo. Uma mensagem inválida vai
direto para a fila de mensagens mortas, e uma falha passageira é tentada de novo com backoff, até
cinco vezes.

> Explicação completa: [consumidor da fila](docs/architecture/queue-consumer.md)

---

### Formato do erro

Todo erro tem o mesmo corpo. O `code` é estável e é o que o provedor deve usar; a `message` é para
quem lê, e o `details` só aparece em erros de validação.

```json
{
  "code": "INVALID_REQUEST",
  "message": "The body of the request is invalid",
  "details": [
    {
      "field": "initialBalance.amount",
      "message": "Invalid input: expected string, received number"
    }
  ]
}
```

| Status | Códigos |
|---|---|
| `400` | `INVALID_REQUEST`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_AMOUNT`, `INVALID_CURRENCY`, `NEGATIVE_INITIAL_BALANCE`, `KIND_NOT_SUBMITTABLE`, `RESERVED_PROVIDER`, `INVALID_TRANSACTION_AMOUNT`, `REFERENCE_REQUIRED`, `REFERENCE_NOT_ALLOWED`, `INVALID_CURSOR` |
| `401` | `AUTH_UNAUTHENTICATED` |
| `403` | `AUTH_FORBIDDEN`, `AUTH_PROVIDER_MISMATCH` |
| `404` | `WALLET_NOT_FOUND`, `TRANSACTION_NOT_FOUND`, `ROUTE_NOT_FOUND` |
| `405` | `METHOD_NOT_ALLOWED` |
| `409` | `IDEMPOTENCY_KEY_CONFLICT`, `EXTERNAL_TRANSACTION_CONFLICT`, `WALLET_ALREADY_EXISTS` |
| `413` | `PAYLOAD_TOO_LARGE` |
| `415` | `UNSUPPORTED_MEDIA_TYPE` |
| `422` | `AMOUNT_OUT_OF_RANGE` |
| `500` | `INTERNAL_ERROR` |
| `503` | `TEMPORARILY_UNAVAILABLE`, `CONCURRENT_WALLET_UPDATE` |

## Eventos publicados

Cada resultado vira um evento na fila `wagering-events.fifo`, sempre com o mesmo envelope:
`eventId`, `eventType`, `aggregateId`, `occurredAt`, `correlationId`, `causationId` e `data`.

| Evento | Quando |
|---|---|
| `WagerTransactionProcessed` | Uma operação foi aplicada |
| `WagerTransactionRejected` | Uma operação foi recusada por regra de negócio |
| `WagerTransactionPendingReference` | Uma operação está esperando a referência |
| `WalletBalanceChanged` | O saldo de uma wallet mudou, com o lançamento do ledger |

> Explicação completa: [eventos de integração](docs/architecture/integration-events.md)

## Documentação

| Documento | Descrição |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | O resumo de cada decisão técnica, com o porquê |
| [docs/](docs/readme.md) | A explicação detalhada de cada parte |
| [Setup](docs/guides/setup.md) | Como rodar do zero, como conferir e os problemas comuns |
| [Convenções](docs/guides/conventions.md) | Onde fica cada coisa e as regras que segui |
| [Testes](docs/architecture/testing.md) | Os tipos de teste e o que cada um prova |
| [Teste de carga](docs/architecture/load-test.md) | A metodologia, os números e a análise |
| [Swagger](docs/swagger/readme.md) | A especificação OpenAPI |
