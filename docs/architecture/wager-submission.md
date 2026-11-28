# Submissão de transação e concorrência

O `SubmitWagerTransactionUseCase` recebe uma operação do provedor (aposta, prêmio, perda, estorno
ou rollback) e a aplica. É o mesmo caso de uso para a entrada HTTP, explicada em
[API HTTP](http-api.md), e para a fila, explicada em [consumidor da fila](queue-consumer.md). Ele fica em `src/modules/wagering/application/use-cases/`.

## O fluxo

Antes de abrir qualquer transação SQL, o caso de uso confere o que não depende do banco:

1. Se houver um provedor autenticado, ele precisa ser o mesmo da operação. Senão,
   `ProviderMismatchError` (`AUTH_PROVIDER_MISMATCH`). Hoje a autenticação está desligada, então
   esse provedor não vem, e a conferência não acontece.
2. Calcula o hash do payload.
3. Cria a `WagerTransaction` em `PENDING`. É aqui que o domínio recusa entrada inválida, como um
   `OPENING` vindo de fora, valor zero ou um `REFUND` sem referência.

Depois, tudo acontece numa única transação SQL:

```mermaid
sequenceDiagram
    autonumber
    participant UC as Caso de uso
    participant DB as PostgreSQL

    UC->>DB: SELECT wallet FOR UPDATE
    alt wallet não existe
        UC-->>UC: WalletNotFoundError
    end
    UC->>DB: INSERT transação ON CONFLICT DO NOTHING
    alt a chave já existia
        UC->>DB: SELECT transação pela chave
        alt mesmo hash
            UC-->>UC: devolve o resultado gravado, idempotentReplay true
        else hash diferente
            UC-->>UC: IdempotencyKeyConflictError
        end
    else chave nova
        UC->>DB: SELECT referência, quando houver
        UC->>UC: aplica as regras no domínio
        UC->>DB: UPDATE wallet e INSERT lançamento, quando o saldo muda
        UC->>DB: UPDATE resultado da transação
        UC->>DB: INSERT eventos na outbox
    end
    UC->>DB: COMMIT
```

Ou tudo é confirmado junto, ou nada é: a transação, o saldo, o lançamento e os eventos da outbox.
Quando a entrada é a fila, o registro da inbox entra na mesma transação, antes do lock da wallet.
Ele está explicado em [consumidor da fila](queue-consumer.md#inbox).

## A ordem dos locks

A wallet é travada **antes** do claim da idempotency key. O plano inicial era o contrário, mas essa
ordem causa deadlock.

O motivo é a chave estrangeira de `wager_transactions` para `wallets`. Ao inserir a transação, o
Postgres pega um lock fraco na linha da wallet (`FOR KEY SHARE`), para ela não sumir enquanto a
transação existe. O `SELECT ... FOR UPDATE` é incompatível com esse lock. Então, com duas apostas
na mesma wallet:

| Passo | Aposta A | Aposta B |
|---|---|---|
| 1 | Insere a transação e pega o lock fraco da wallet | |
| 2 | | Insere a transação e pega o lock fraco da wallet |
| 3 | `FOR UPDATE` espera o lock fraco de B | |
| 4 | | `FOR UPDATE` espera o lock fraco de A |

Um espera o outro para sempre, e o Postgres derruba um dos dois. Travando a wallet primeiro, as
operações da mesma wallet fazem fila no lock, e o claim de cada uma já acontece com a wallet na mão.

O lock é por wallet, nunca global: wallets diferentes não esperam umas pelas outras. A referência
nunca é travada, porque ela é sempre da mesma wallet, que já está travada.

## Idempotência

O claim é um `INSERT ... ON CONFLICT (provider_id, idempotency_key) DO NOTHING`:

- **Gravou:** a chave é nova, e esta chamada processa a transação.
- **Não gravou:** a chave já existia. O caso de uso lê a transação gravada e compara o hash.
  Mesmo hash é replay: a resposta é montada com o que está gravado, inclusive o saldo daquele
  momento, e nada muda. Hash diferente é conflito (`IDEMPOTENCY_KEY_CONFLICT`), e não replay.

Se dois pedidos com a mesma chave chegarem juntos, o segundo `INSERT` espera o primeiro confirmar e
então não grava. Por isso a mesma aposta enviada 50 vezes ao mesmo tempo produz um único débito, e
as outras 49 respostas são replays com o mesmo `transactionId`. Nada disso depende de memória: a
verdade é o `UNIQUE` do banco.

Dois casos que tratei à parte:

| Situação | O que acontece |
|---|---|
| Chave nova, mas o mesmo `externalTransactionId` do mesmo provedor já existe | `ExternalTransactionConflictError` (`EXTERNAL_TRANSACTION_CONFLICT`). O `ON CONFLICT` só cobre a chave, então o `UNIQUE` do id externo continua barrando, e o repositório traduz o erro |
| A wallet do payload não existe, mas a chave já foi usada | `IdempotencyKeyConflictError`. Como a wallet faz parte do hash, um replay de verdade nunca aponta para outra wallet |

O resultado do caso de uso tem `transactionId`, `status`, `balance` (o saldo observado), o
`failureCode` e `idempotentReplay`.

## As regras, com a wallet travada

As regras ficam no `WagerTransactionProcessor` (`wagering/application/services/`), separado do caso
de uso porque o worker de `PENDING_REFERENCE` usa o mesmo caminho. A ordem é:

| Ordem | Conferência | Se falhar |
|---|---|---|
| 1 | O jogador é o dono da wallet | `REJECTED` com `WALLET_OWNER_MISMATCH` |
| 2 | A moeda é a da wallet | `REJECTED` com `CURRENCY_MISMATCH` |
| 3 | A referência existe | `PENDING_REFERENCE` |
| 4 | As regras de referência do domínio (`evaluateReference`) | `REJECTED` com o código do domínio, ou `PENDING_REFERENCE` se a referência ainda não terminou |
| 5 | Em `REFUND` e `ROLLBACK`, a referência ainda não foi revertida | `REJECTED` com `ALREADY_REVERSED` |
| 6 | Há saldo para o débito | `REJECTED` com `INSUFFICIENT_FUNDS` na aposta e `REVERSAL_WOULD_OVERDRAW` na reversão |

Passando por tudo, a transação vira `PROCESSED`. Se ela mexe no saldo, a wallet anda e o lançamento
é gravado. O `LOSS` é processado sem lançamento, com o saldo atual como saldo observado.

As rejeições guardam o saldo que a wallet tinha naquele momento, para o replay devolver o mesmo.
Há duas exceções, que não guardam saldo nenhum:

| Rejeição | Por que fica sem saldo |
|---|---|
| `WALLET_OWNER_MISMATCH` | Quem mandou não é o dono da wallet. Devolver o saldo revelaria o saldo de outro jogador |
| `CURRENCY_MISMATCH` | O saldo da wallet está numa moeda, e a transação, em outra. O saldo observado fica na moeda da transação, então gravar o da wallet mudaria a moeda dele no replay |

Os testes contra a API pegaram esse caso: antes, o replay de uma aposta em USD numa wallet em BRL
devolvia o saldo da wallet marcado como USD.

A conferência do dono vem antes de tudo de propósito: uma transação para a wallet de outro jogador
não deve revelar nada sobre ela. Ela vira uma rejeição gravada, e não um erro sem registro, porque o
pedido é válido e precisa ficar auditável, e o replay precisa devolver a mesma resposta.

### Reversão única

O desafio diz que uma referência não pode ser revertida duas vezes. Eu pergunto ao banco antes
(`hasProcessedReversal`), com a wallet travada. Como toda reversão da mesma wallet passa pelo mesmo
lock, a resposta é confiável. O índice único `wager_transactions_single_reversal` continua lá como
última barreira: se algum dia o código errar, o banco recusa o segundo crédito.

Preferi perguntar antes a capturar o erro do índice porque, no Postgres, um erro dentro da
transação invalida a transação inteira. Para seguir e gravar a rejeição, eu precisaria de um
savepoint.

### Eventos

Na mesma transação, entram na outbox:

| Resultado | Eventos |
|---|---|
| `PROCESSED` com movimento | `WagerTransactionProcessed` e `WalletBalanceChanged` |
| `PROCESSED` sem movimento (`LOSS`) | `WagerTransactionProcessed` |
| `REJECTED` | `WagerTransactionRejected` |
| `PENDING_REFERENCE` | `WagerTransactionPendingReference` |

Os eventos levam o `correlationId` do pedido e, quando a transação vem da fila, o `causationId`, que é
o `messageId` da mensagem.

Quando a transação termina, o processador também acorda as pendentes que esperam por ela, para o
worker de pendentes aplicá-las na hora (veja
[referências pendentes](pending-references.md#a-referência-que-chega-acorda-a-pendente)).

Se o processador recebe uma transação que já está em `PENDING_REFERENCE` e a referência continua
faltando, nada muda e nenhum evento sai. Isso é para o worker de pendentes, que conta a tentativa
e agenda a próxima (veja [referências pendentes](pending-references.md)).

## O que não vira transação gravada

| Situação | Erro | Por quê |
|---|---|---|
| Entrada inválida | Os erros do domínio, como `INVALID_TRANSACTION_AMOUNT` | O pedido nem chega a ser uma transação |
| Provedor diferente do autenticado | `AUTH_PROVIDER_MISMATCH` | O chamador não pode agir por outro provedor |
| Wallet inexistente | `WALLET_NOT_FOUND` | A chave estrangeira exige que a wallet exista. Reenviar o mesmo pedido dá o mesmo erro |
| Conflito de idempotência | `IDEMPOTENCY_KEY_CONFLICT` e `EXTERNAL_TRANSACTION_CONFLICT` | Já existe uma transação gravada para aquela chave ou id |
| Crédito acima do maior saldo possível | `AMOUNT_OUT_OF_RANGE` | O `Money` recusa o resultado, e a transação SQL é desfeita. Se a transação já estava gravada esperando a referência, o worker de pendentes grava a rejeição com esse código (veja [referências pendentes](pending-references.md#o-que-pode-acontecer-em-cada-tentativa)) |

O status HTTP de cada um está em [API HTTP](http-api.md#status-http).

## Concorrência

A estratégia é lock pessimista por wallet, com outras barreiras no banco para o caso de o lock
falhar:

| Barreira | Onde | O que impede |
|---|---|---|
| `SELECT ... FOR UPDATE` da wallet | Caso de uso | Duas operações da mesma wallet decidirem sobre o mesmo saldo |
| `UPDATE` condicionado à versão anterior | `recordMovement` | Gravar um saldo calculado a partir de uma versão antiga |
| `UNIQUE (wallet_id, wallet_version)` | Banco | Dois lançamentos com a mesma versão |
| Cadeia do ledger | Banco | Um lançamento que não começa onde o anterior terminou |
| `CHECK (balance >= 0)` | Banco | Saldo negativo |
| Triggers adiadas | Banco | Saldo e ledger diferentes no `COMMIT` |

Escolhi o lock pessimista, e não o otimista com retry, porque a wallet é justamente o ponto de
disputa: numa wallet muito usada, o otimista faria muitas tentativas perdidas. Com o lock, as
operações da mesma wallet fazem fila e cada uma decide com o saldo certo. O custo é que uma wallet
muito usada processa uma operação por vez, o que é o comportamento correto para dinheiro.

No cenário do desafio, com saldo de `100.00` e duas apostas de `80.00` ao mesmo tempo, a primeira
que pega o lock é processada, e a segunda encontra `20.00` e é rejeitada com `INSUFFICIENT_FUNDS`.
Sobra exatamente um débito no ledger.

## Abertura da wallet

O `OpenWalletUseCase` abre a wallet e, quando o saldo inicial é maior que zero, grava na mesma
transação SQL a transação interna `OPENING` já `PROCESSED`, o lançamento `CREDIT` e os eventos
`WagerTransactionProcessed` e `WalletBalanceChanged`. Com saldo zero, grava só a wallet.

Ele fica no contexto de apostas, e não no da wallet, porque a abertura cria uma `WagerTransaction`,
e `wallet/` não pode conhecer `wagering/`. A wallet duplicada para o mesmo jogador e moeda vira
`WalletAlreadyExistsError` (`WALLET_ALREADY_EXISTS`), traduzido do `UNIQUE` do banco.

O hash da abertura é calculado sobre os mesmos campos de negócio, montados pelo
`describeOpeningPayload` do domínio. É a mesma função que o `createOpening` usa para preencher os
campos internos, então os dois nunca divergem.

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/modules/wagering/application/` | Cada regra e cada erro, com repositórios em memória que imitam o banco, inclusive o desfazer da transação |
| `tests/integration/database/repositories/` | Cada repositório no Postgres de verdade: o claim, a tradução dos erros, o lock que faz o segundo esperar e o que não trava outra wallet |
| `tests/integration/wagering/` | O caso de uso inteiro no Postgres de verdade, com paralelismo real |

Os testes de concorrência rodam as chamadas com `Promise.all`. Cada chamada usa uma conexão própria
do pool, então são transações simultâneas de verdade no Postgres:

- duas apostas de `80.00` sobre `100.00`, repetido cinco vezes;
- a mesma aposta 50 vezes ao mesmo tempo;
- 20 apostas de `10.00` sobre `100.00`;
- oito wallets com quatro apostas cada, todas juntas;
- dois estornos da mesma aposta ao mesmo tempo.

Todos terminam conferindo que o saldo da wallet é igual ao saldo reconstruído pelo ledger.

## Limitações

- Os testes de integração rodam num processo só, com várias conexões. O mesmo cenário com três
  instâncias separadas roda no script de cenários, explicado em [testes](testing.md).
- A conferência do provedor autenticado só passa a valer quando a autenticação for ligada. Ela é
  testada com o adapter de identidade trocado, em `tests/end-to-end/`.

## O que depende da submissão

O worker de pendentes reaproveita o `WagerTransactionProcessor` (veja
[referências pendentes](pending-references.md)), os eventos que a submissão grava são publicados
pelo [publisher da outbox](outbox-publisher.md), e a [reconciliação](reconciliation.md) confere que
o saldo de cada wallet continua batendo com o ledger.
