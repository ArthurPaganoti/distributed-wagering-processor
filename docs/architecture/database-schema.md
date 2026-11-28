# Schema do banco

O desafio exige que as garantias de unicidade, imutabilidade e saldo nunca negativo estejam no
schema do banco, e não só no código. O domínio já confere tudo isso, mas é o banco que garante,
mesmo com várias instâncias rodando ao mesmo tempo e mesmo se algum código tiver um bug.

São cinco tabelas, cada uma criada por uma migration própria em `infrastructure/database/migrations/`.
Mudanças depois disso entram em migrations novas, como as que acrescentaram os códigos
`WALLET_OWNER_MISMATCH` e `AMOUNT_OUT_OF_RANGE`.

## wallets

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | `uuid` | Chave primária |
| `player_id` | `text` | O jogador, como o provedor mandou |
| `currency` | `char(3)` | Código ISO-4217 |
| `balance` | `numeric(20,2)` | Decimal exato |
| `version` | `integer` | Começa em 1 e sobe a cada movimento |
| `created_at` e `updated_at` | `timestamptz` | Sempre em UTC |

| Garantia | Como |
|---|---|
| No máximo uma wallet por jogador e moeda | `UNIQUE (player_id, currency)` |
| Saldo nunca negativo | `CHECK (balance >= 0)` |
| A wallet nasce na versão 1 | Trigger `wallets_guard_insert` |
| Versão válida | `CHECK (version >= 1)` |
| Moeda no formato certo | `CHECK (currency ~ '^[A-Z]{3}$')` |
| Jogador, moeda e data de criação nunca mudam | Trigger `wallets_guard_update` |
| O saldo só muda subindo a versão em exatamente 1, e a versão só muda junto com o saldo | Trigger `wallets_guard_update` |
| O saldo sempre bate com o último lançamento do ledger | Trigger adiada `wallets_balance_matches_ledger` |
| Wallets nunca são apagadas | Triggers que recusam `DELETE` e `TRUNCATE` |

## wager_transactions

Guarda o que o provedor mandou, o estado da transação e o resultado para o replay.

| Garantia | Como |
|---|---|
| Idempotency key única por provedor | `UNIQUE (provider_id, idempotency_key)` |
| Id externo único por provedor | `UNIQUE (provider_id, external_transaction_id)` |
| Uma referência só é revertida uma vez, por qualquer tipo de reversão | Índice único parcial `wager_transactions_single_reversal` em `reference_transaction_id`, só para `REFUND` e `ROLLBACK` em `PROCESSED` |
| Tipos e estados válidos | `CHECK` com as listas do domínio |
| O provedor `internal` só existe na abertura, e a abertura só existe com ele | `CHECK` |
| Valor maior que zero, exceto `LOSS`, que aceita zero | `CHECK` |
| `REFUND` e `ROLLBACK` sempre com referência, e `BET` e `OPENING` nunca | `CHECK` |
| `PROCESSED` sempre com data de processamento e saldo observado, e só ele tem data de processamento | `CHECK` |
| Reversão processada sempre com a referência resolvida | `CHECK` |
| `REJECTED` só com código de negócio, `FAILED` só com `PROCESSING_FAILED`, e os outros estados sem código | `CHECK` |
| Hash do payload no formato SHA-256 em hexadecimal | `CHECK` |
| Uma transação terminal nunca muda | Trigger `wager_transactions_guard_update` |
| Uma transação esperando a referência não volta para `PENDING` | Trigger `wager_transactions_guard_update` |
| O que o provedor mandou nunca muda: valor, tipo, wallet, referência externa e os outros campos | Trigger `wager_transactions_guard_update` |
| Uma transação processada que mexe no saldo tem lançamento, e as outras não têm | Trigger adiada `wager_transactions_match_ledger` |
| Transações nunca são apagadas | Triggers que recusam `DELETE` e `TRUNCATE` |

O índice da reversão única é a última barreira contra crédito duplo. O caso de uso já pergunta ao
banco, com a wallet travada, se a referência foi revertida, e rejeita com `ALREADY_REVERSED`. Se
algum dia o código errar, só o primeiro estorno consegue gravar `PROCESSED`, e o segundo recebe um
erro de unicidade.

Também há um índice para o worker achar as transações em `PENDING_REFERENCE` já vencidas, por
`next_reference_attempt_at` e `created_at`, outro para achar as pendentes que esperam uma
transação, por provedor e referência, e outro para listar as transações de uma wallet.

As colunas `reference_attempts` e `next_reference_attempt_at` guardam as tentativas do worker de
pendentes:

| Garantia | Como |
|---|---|
| Tentativas nunca negativas | `CHECK (reference_attempts >= 0)` |
| Só transações com referência têm tentativas | `CHECK` de que, sem referência, as duas colunas ficam vazias |
| Fora de `PENDING_REFERENCE`, nada agendado | `CHECK` de que `next_reference_attempt_at` é vazia nos outros estados |
| Tentativas só sobem | A trigger de `UPDATE` recusa diminuir `reference_attempts` |

Elas vieram numa migration própria, `add_pending_reference_attempts`, porque a migration da tabela
já estava commitada (veja [referências pendentes](pending-references.md#as-colunas-novas)).

## wallet_ledger_entries

| Garantia | Como |
|---|---|
| No máximo um lançamento por transação | `UNIQUE (wallet_id, transaction_id)` |
| Duas operações nunca produzem a mesma versão, a barreira contra lost update | `UNIQUE (wallet_id, wallet_version)` |
| A conta do lançamento fecha | `CHECK` por direção: no crédito, `balance_after = balance_before + amount`; no débito, `balance_after = balance_before - amount` |
| Valor sempre maior que zero | `CHECK (amount > 0)` |
| Saldos nunca negativos | `CHECK` em `balance_before` e `balance_after` |
| A moeda é a da wallet | Chave estrangeira composta `(wallet_id, currency)` para `wallets (id, currency)` |
| A transação é da mesma wallet | Chave estrangeira composta `(transaction_id, wallet_id)` para `wager_transactions (id, wallet_id)` |
| Cada lançamento começa onde o anterior terminou, sem pular versão | Trigger `wallet_ledger_entries_guard_chain` |
| O lançamento corresponde a uma transação processada que mexe no saldo, com o mesmo valor e moeda | Trigger adiada `wallet_ledger_entries_match_transaction` |
| O lançamento não fica à frente da wallet | Trigger adiada `wallet_ledger_entries_match_transaction` |
| Lançamentos nunca mudam nem são apagados | Triggers que recusam `UPDATE`, `DELETE` e `TRUNCATE` |

A imutabilidade usa trigger, e não `REVOKE`. O `REVOKE` não restringe o dono da tabela, que é o
mesmo usuário da aplicação. A trigger vale para todo mundo.

## inbox_messages

| Garantia | Como |
|---|---|
| Uma mensagem é processada uma vez por consumidor | Chave primária `(consumer_name, message_id)` |
| Hash do payload no formato SHA-256 | `CHECK` |

O consumidor grava a mensagem com `INSERT ... ON CONFLICT DO NOTHING`, na mesma transação SQL da
transação de aposta. Se nada for gravado, a mensagem já foi vista, e basta confirmar o recebimento
na fila sem processar de novo (veja [consumidor da fila](queue-consumer.md#inbox)).

## outbox_messages

| Garantia | Como |
|---|---|
| Um evento entra uma vez | Chave primária no `id`, que é o `eventId` |
| O envelope bate com a linha | `CHECK` de que `eventId`, `eventType` e `aggregateId` do `payload` são iguais às colunas |
| Tentativas nunca negativas | `CHECK (attempts >= 0)` |
| O evento gravado não muda | Trigger de `UPDATE` que recusa mudar `id`, `aggregate_id`, `event_type`, `payload` e `occurred_at` |
| Publicado continua publicado | A mesma trigger recusa tirar ou trocar o `published_at` de um evento já publicado |
| Tentativas só sobem | A mesma trigger recusa diminuir o `attempts` |

Um índice parcial em `occurred_at`, só para os eventos ainda não publicados, deixa a busca do
publisher rápida mesmo com a tabela grande.

O publisher só muda `attempts`, `next_attempt_at` e `published_at`. A trigger veio numa migration
própria, `guard_outbox_message_changes`, porque a migration da tabela já estava commitada (veja
[publisher da outbox](outbox-publisher.md#o-banco-protege-a-outbox)).

## Por que verificações adiadas

Algumas regras envolvem mais de uma tabela. Por exemplo: o saldo da wallet bate com o último
lançamento. Dentro de uma transação SQL, as linhas são gravadas uma de cada vez, e no meio do
caminho a regra ainda não vale: a wallet já mudou, mas o lançamento ainda não foi gravado.

Por isso essas regras são triggers adiadas (`DEFERRABLE INITIALLY DEFERRED`). Elas rodam no
`COMMIT`, quando tudo já foi gravado. Se alguma falhar, o `COMMIT` inteiro é desfeito.

Juntas, as três triggers adiadas garantem o que o desafio pede: toda alteração de saldo tem um
lançamento correspondente no ledger, e vice-versa.

## Cuidados que tomei no SQL

- **`NULL` em `CHECK`:** no Postgres, um `CHECK` que resulta em `NULL` passa. Por isso, as regras
  que olham colunas opcionais, como o `failure_code` e os campos do `payload`, tratam o `NULL`
  explicitamente. Um teste pegou o caso do `failure_code`, e foi revisando por causa dele que achei
  o do `payload`.
- **Sem comparação de horário entre colunas:** regras como "processado depois de criado" quebrariam
  com relógios um pouco diferentes entre instâncias. A ordem dos lançamentos vem da versão, e não
  do relógio.
- **Arredondamento do `NUMERIC`:** o Postgres arredonda sozinho um valor com mais de duas casas
  quando ele é gravado num `numeric(20,2)`, e depois disso não há como saber que ele tinha mais
  casas. Quem impede esse arredondamento é o `Money`, que nunca produz mais de duas casas.

## O que fica fora do banco

Algumas regras de negócio da seção 7 do desafio ficam só no domínio, no `evaluateReference` da
transação:

- a referência ser do mesmo jogador, wallet e rodada;
- o tipo da referência ser permitido;
- o valor da reversão ser igual ao da referência.

O mesmo vale para o jogador da transação ser o dono da wallet. Essa conferência fica no caso de
uso de submissão, que grava a rejeição com `WALLET_OWNER_MISMATCH`.

Essas regras não viram constraint porque uma transação que quebra essas regras não é descartada: ela é
gravada como `REJECTED`, com o código de falha, para ficar auditável e para o replay devolver a
mesma rejeição. Uma constraint impediria justamente essa gravação. O que o banco garante é o que
nunca pode acontecer, nem numa rejeição: saldo negativo, lançamento errado ou duplicado, crédito
duplo e alteração do que já foi gravado.

## Listas repetidas do domínio

Os tipos, os estados e os códigos de falha aparecem nos `CHECK` e também no domínio. Os testes de
integração gravam cada valor das listas do domínio, então, se alguém acrescentar um valor no código
e esquecer a migration, um teste falha.

Para acrescentar um código, a migration troca o `CHECK` por um novo com a lista maior. O `down` volta
para a lista antiga com `NOT VALID`: o Postgres passa a recusar o código nas linhas novas, mas não
confere as que já existem. Sem isso, o `down` falharia assim que alguma transação usasse o código, e
essas linhas não podem ser apagadas nem alteradas.

## Testes

Cada garantia tem um teste de integração que tenta quebrá-la no Postgres de verdade, em
`tests/integration/database/schema/`. Cada teste roda numa transação desfeita no final, então os
testes não deixam dados para trás e não dependem uns dos outros. As triggers adiadas são testadas
com `SET CONSTRAINTS ALL IMMEDIATE`, que roda as verificações na hora, sem precisar do `COMMIT`.

## Como o código usa o schema

O mapeamento das tabelas para o MikroORM e os repositórios estão em
[persistência](persistence.md). A ordem dos comandos, o lock por wallet e o claim da idempotency key
estão em [submissão de transação](wager-submission.md).
