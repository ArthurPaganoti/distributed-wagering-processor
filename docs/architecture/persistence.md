# Persistência com MikroORM

Este documento explica como o domínio vai para o banco e volta: o mapeamento das tabelas, o
mapeamento do `Money`, os repositórios e a transação. A escolha do MikroORM está em
[banco de dados e migrations](database-and-migrations.md).

## O domínio não é a entidade do ORM

As classes do domínio (`Wallet`, `WagerTransaction`, `WalletLedgerEntry` e `OutboxMessage`) têm
construtor privado, estado encapsulado e transições explícitas. Elas não sabem que existe banco.

Por isso, o MikroORM não mapeia essas classes. Ele mapeia **records**, que são só o formato de uma
linha de cada tabela. Eles ficam em `infrastructure/database/records/` e são definidos com o
`defineEntity`, sem decorators:

| Record | Tabela |
|---|---|
| `WalletRecord` | `wallets` |
| `WagerTransactionRecord` | `wager_transactions` |
| `WalletLedgerEntryRecord` | `wallet_ledger_entries` |
| `OutboxMessageRecord` | `outbox_messages` |
| `InboxMessageRecord` | `inbox_messages` |

Entre os dois lados ficam os **mappers**, em `infrastructure/database/mappers/`. Na ida, eles
transformam o objeto do domínio numa linha. Na volta, montam o objeto pelo `rehydrate`, que não
valida as regras de novo, como o desafio pede.

Assim o domínio continua sem nenhum import de banco ou de framework, e uma mudança de coluna fica
só na infraestrutura.

## Mapeamento do Money

Valor e moeda ficam em colunas separadas, como o desafio permite. O valor vai em `NUMERIC(20,2)`,
e o record declara essa coluna como decimal no modo `string`. Com isso, o MikroORM entrega e recebe
o valor como texto (`"975.00"`), nunca como `number`.

| Sentido | Como |
|---|---|
| Domínio para o banco | `money.toJSON().amount`, sempre com duas casas, e `money.currency` |
| Banco para o domínio | `Money.from({ amount, currency })`, com o texto que o Postgres devolveu |

O saldo observado e os saldos do lançamento usam a moeda da própria linha, porque o banco já
garante que é a mesma da wallet.

## Repositórios

Cada repositório implementa uma porta da camada de aplicação:

| Porta | Onde fica | Implementação |
|---|---|---|
| `WalletRepositoryPort` | `wallet/application/ports/` | `MikroOrmWalletRepository` |
| `WagerTransactionRepositoryPort` | `wagering/application/ports/` | `MikroOrmWagerTransactionRepository` |
| `OutboxRepositoryPort` | `integration/application/ports/` | `MikroOrmOutboxRepository` |
| `InboxRepositoryPort` | `integration/application/ports/` | `MikroOrmInboxRepository` |

Os métodos são poucos e dizem exatamente o que fazem no banco:

| Método | SQL |
|---|---|
| `findForUpdate` | `SELECT ... FOR UPDATE` da wallet |
| `add` (wallet) | `INSERT` |
| `recordMovement` | `UPDATE` da wallet condicionado à versão anterior, mais o `INSERT` do lançamento |
| `appendLedgerEntry` | `INSERT` do lançamento |
| `claim` | `INSERT ... ON CONFLICT (provider_id, idempotency_key) DO NOTHING` |
| `add` (transação) | `INSERT` |
| `update` | `UPDATE` só das colunas de resultado: estado, referência resolvida, código, saldo observado e data de processamento |
| `findByIdempotencyKey` e `findByExternalTransactionId` | `SELECT` sem lock |
| `hasProcessedReversal` | `SELECT count(*)` das reversões processadas de uma referência |
| `add` (outbox) | `INSERT` de todas as mensagens de uma vez |
| `receive` (inbox) | `INSERT ... ON CONFLICT (consumer_name, message_id) DO NOTHING` |
| `find` (inbox) | `SELECT` da mensagem pelo consumidor e pelo `messageId` |
| `markProcessed` (inbox) | `UPDATE` da data de processamento |

### Por que escrevo com operações explícitas

O MikroORM tem Unit of Work: ele acompanha as entidades carregadas e grava tudo no `flush`,
escolhendo a ordem dos comandos. Eu não uso esse caminho para escrever. Os repositórios usam
`insert`, `nativeUpdate` e o query builder, que mandam o comando na hora.

Fiz assim por dois motivos:

- **A ordem importa.** As triggers do banco conferem a cadeia do ledger no `INSERT` de cada
  lançamento, e a chave estrangeira do lançamento exige que a transação já exista. Com comandos
  explícitos, a ordem é a do código, e não a que o ORM calcular.
- **O domínio não é a entidade gerenciada.** Como o ORM só vê os records, não haveria o que
  acompanhar. Os records lidos são carregados sem identity map (`disableIdentityMap`), porque
  viram objetos do domínio logo em seguida.

As consultas da API usam leitores separados, em `infrastructure/database/readers/`:
`MikroOrmWalletReader` e `MikroOrmWagerTransactionReader`. Eles implementam as portas
`WalletReaderPort` e `WagerTransactionReaderPort`, leem sem lock e fora de transação, porque uma
consulta não decide nada sobre o saldo. Todas as leituras passam pelo `readOnlyQuery`, que cria o
`EntityManager` da consulta e traduz a falha passageira do banco.

As colunas que se repetem nos records, como o valor em `NUMERIC(20,2)`, a moeda e o hash, são
definidas uma vez em `records/columns.ts`. Na volta, o `Money` é montado pelo `moneyFromColumns`.

O que eu uso do MikroORM: o mapeamento das colunas, a conversão de tipos, o `transactional()`, o
`LockMode.PESSIMISTIC_WRITE` e a tradução dos erros do driver em exceções com o nome da constraint.

### Erros do banco que viram erros da aplicação

Só dois erros do banco têm significado de negócio, e o repositório traduz cada um pelo nome da
constraint:

| Constraint | Erro | Código |
|---|---|---|
| `wallets_player_currency_unique` | `WalletAlreadyExistsError` | `WALLET_ALREADY_EXISTS` |
| `wager_transactions_external_id_unique` | `ExternalTransactionConflictError` | `EXTERNAL_TRANSACTION_CONFLICT` |

Qualquer outro erro passa sem tradução. Se acontecer, é bug ou falha de infraestrutura, e não
regra de negócio.

Uma falha passageira do banco, como a conexão recusada, vira `TemporarilyUnavailableError`
(`TEMPORARILY_UNAVAILABLE`) na unidade de trabalho e nos leitores. A lista do que conta como
passageiro está em [API HTTP](http-api.md#falha-passageira).

O `recordMovement` também lança `ConcurrentWalletUpdateError` (`CONCURRENT_WALLET_UPDATE`) quando o
`UPDATE` não encontra a wallet na versão esperada. Com o lock da wallet isso nunca deveria
acontecer. É a terceira barreira contra lost update, explicada na
[submissão de transação](wager-submission.md).

## Unidade de trabalho

Os casos de uso não conhecem o MikroORM. Eles recebem a porta `WageringUnitOfWorkPort`, que tem um
único método, `run`. Ele abre uma transação SQL, entrega os repositórios ligados a ela e faz o
`COMMIT` no fim. Se qualquer coisa lançar erro, inclusive as triggers adiadas que rodam no
`COMMIT`, tudo é desfeito.

A implementação, `MikroOrmWageringUnitOfWork`, cria um `EntityManager` novo para cada chamada
(`em.fork()`) e roda o trabalho dentro do `transactional()`. Cada chamada usa uma conexão própria
do pool, então duas chamadas ao mesmo tempo são duas transações de verdade no Postgres.

O nível de isolamento é o padrão do Postgres, `READ COMMITTED`. Ele basta porque toda decisão que
depende do saldo acontece com a wallet travada, e porque cada comando enxerga o que outras
transações já confirmaram, o que o claim da idempotency key precisa.

## Identificadores e relógio

O domínio não gera ids nem lê o relógio. Quem faz isso são duas portas do `shared/`:

| Porta | Implementação | O que faz |
|---|---|---|
| `IdentifierGeneratorPort` | `TimeOrderedIdentifierGenerator` | Gera UUID versão 7 com o `Bun.randomUUIDv7()` |
| `ClockPort` | `SystemClock` | Devolve a hora atual |

Escolhi o UUID versão 7 porque ele começa pela hora. Ids gerados em sequência ficam em ordem, o que
deixa os índices de chave primária mais compactos do que com ids aleatórios. Os exemplos do desafio
também são UUID versão 7.

Nos testes de unidade, as duas portas são trocadas por versões previsíveis: um relógio parado e um
gerador que conta (`generated-1`, `generated-2` e assim por diante).

## Onde cada peça fica

| Peça | Pasta |
|---|---|
| Records | `infrastructure/database/records/` |
| Mappers | `infrastructure/database/mappers/` |
| Repositórios | `infrastructure/database/repositories/` |
| Leitores das consultas | `infrastructure/database/readers/` |
| Tradução das falhas passageiras | `infrastructure/database/translate-transient-failure.ts` |
| Unidade de trabalho | `infrastructure/database/mikro-orm-wagering-unit-of-work.ts` |
| Relógio e ids | `infrastructure/system/` |

O `DatabaseModule` fornece a unidade de trabalho, e o `SystemModule` fornece o relógio e o gerador
de ids. Os casos de uso são montados no `RootModule`.
