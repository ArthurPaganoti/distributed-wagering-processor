# Referências pendentes

Um `REFUND`, `ROLLBACK`, `WIN` ou `LOSS` pode chegar antes da transação que ele referencia. Nesse
caso ele fica gravado como `PENDING_REFERENCE`, a resposta é `202`, e o evento
`WagerTransactionPendingReference` vai para a outbox (veja
[submissão de transação](wager-submission.md)). O worker de pendentes tenta de novo mais tarde,
com backoff exponencial, até a referência chegar ou as tentativas acabarem. É a seção 7.1 do
desafio.

## Onde roda

O worker de pendentes roda dentro do worker (`src/worker.ts`), ao lado do consumidor da fila e do
publisher da outbox. São três loops independentes no mesmo processo, e cada instância do worker
roda os três. O loop fica em `infrastructure/scheduling/`, porque é um trabalho agendado que só
fala com o banco.

## Uma rodada

Cada rodada do `RetryPendingReferencesUseCase` (`src/modules/wagering/application/use-cases/`)
faz:

1. **Reserva.** Um `UPDATE` pega até 10 transações em `PENDING_REFERENCE` cuja próxima tentativa
   já venceu, as mais atrasadas primeiro, com `FOR UPDATE SKIP LOCKED`, e muda o
   `next_reference_attempt_at` delas para o fim do lease (30 segundos). É o mesmo desenho do
   [publisher da outbox](outbox-publisher.md#por-que-um-lease-e-não-o-lock-durante-o-envio): o
   `SKIP LOCKED` separa as transações entre os workers, e o lease impede outro worker de pegar a
   mesma transação enquanto ela é tentada.
2. **Nova tentativa, uma transação por vez.** Cada transação reservada abre a sua própria
   transação SQL:
   1. trava a wallet com `SELECT ... FOR UPDATE`;
   2. lê a transação de novo e confere que ela continua em `PENDING_REFERENCE`;
   3. passa pelo mesmo `WagerTransactionProcessor` da submissão, com as mesmas regras de
      referência, de saldo e de reversão única;
   4. se a referência continua faltando, soma uma tentativa e agenda a próxima;
   5. `COMMIT`.

A ordem dos locks é a mesma da submissão: primeiro a wallet, depois o resto (veja
[ordem dos locks](wager-submission.md#a-ordem-dos-locks)). A reserva não espera nenhum lock,
porque o `SKIP LOCKED` pula o que está travado, e por isso não cria deadlock com a submissão.

Ler a transação de novo, já com a wallet travada, é o que torna o lease uma otimização, e não a
garantia. Toda mudança de estado de uma transação que já existe acontece com a wallet dela travada,
na submissão e aqui; a reserva só mexe no horário da próxima tentativa. Então, se dois workers
pegarem a mesma transação, por exemplo porque o lease venceu, o segundo espera o primeiro, lê a
transação já terminada e não faz nada.

Se uma transação falhar no meio, por exemplo porque o banco caiu, só a transação SQL dela é
desfeita. As outras do lote continuam, o motivo vai num aviso do log, e a transação que falhou
volta a ser tentada quando o lease vencer.

## O que pode acontecer em cada tentativa

| A referência | O que acontece | Evento |
|---|---|---|
| Chegou e passou nas regras | `PROCESSED`, com o lançamento no ledger quando mexe no saldo | `WagerTransactionProcessed` e, se mudou o saldo, `WalletBalanceChanged` |
| Chegou e quebra uma regra, como outro valor ou outra rodada | `REJECTED` com o código da regra | `WagerTransactionRejected` |
| Chegou rejeitada ou falhada | `REJECTED` com `REFERENCE_NOT_PROCESSED` | `WagerTransactionRejected` |
| Já foi revertida por outra transação | `REJECTED` com `ALREADY_REVERSED` | `WagerTransactionRejected` |
| Ainda não chegou, ou chegou e ainda não terminou | Uma tentativa a mais e a próxima agendada | Nenhum |
| Não chegou e as tentativas acabaram | `REJECTED` com `REFERENCE_NOT_FOUND` | `WagerTransactionRejected` |
| Existe, não terminou, e as tentativas acabaram | `REJECTED` com `REFERENCE_NOT_PROCESSED` | `WagerTransactionRejected` |
| Chegou, mas o crédito passaria do maior saldo possível | `REJECTED` com `AMOUNT_OUT_OF_RANGE`, sem lançamento | `WagerTransactionRejected` |

O último caso merece explicação. Na submissão, um crédito que passaria do maior saldo responde
`422 AMOUNT_OUT_OF_RANGE` sem gravar nada, porque a transação ainda não existe. Aqui ela já está
gravada, e tratar o erro como falha passageira deixaria a transação presa para sempre: ela voltaria
a cada lease, sem somar tentativa e sem nunca terminar. Achei esse caso forçando o erro num teste.
Por isso o worker rejeita com o mesmo código que a API usa, e a migration
`add_amount_out_of_range_code` acrescentou o código ao `CHECK` dos códigos de falha.

Os eventos entram na outbox na mesma transação SQL da mudança, e o publisher os entrega. Uma
transação que esperou a referência tem, no fim, o evento de pendente e o evento final.

Na rejeição por tentativas esgotadas, o saldo observado é o saldo da wallet naquele momento, como
nas outras rejeições de referência.

## O limite

Escolhi 10 tentativas, com o intervalo começando em 1 segundo e dobrando até o máximo de 5
minutos:

| Tentativa | Espera depois dela |
|---|---|
| 1 | 1 s |
| 2 | 2 s |
| 3 | 4 s |
| 4 | 8 s |
| 5 | 16 s |
| 6 | 32 s |
| 7 | 64 s |
| 8 | 128 s |
| 9 | 256 s |
| 10 | Rejeita |

A primeira tentativa acontece logo, e a décima cerca de 8 minutos e meio depois. A conta do
intervalo é a mesma do consumidor da fila e da outbox, `exponentialBackoffDelay`.

**Por quê:**

- **Fora de ordem costuma ser coisa de segundos.** Duas mensagens do mesmo provedor que chegam
  invertidas, ou uma que passou por um retry, chegam em segundos. As primeiras tentativas, bem
  próximas, resolvem esse caso rápido.
- **Mais que uma queda curta.** Se a referência atrasou por causa de uma fila parada ou de um
  provedor tentando de novo, oito minutos e meio cobrem as quedas comuns, inclusive o próprio
  retry da nossa fila, que vai até 5 entregas com backoff.
- **Não deixar o jogador sem resposta por muito tempo.** Um estorno pendente é dinheiro que o
  jogador ainda não recebeu. Segurar por horas esconde o problema; rejeitar com
  `REFERENCE_NOT_FOUND` devolve ao provedor um código claro para investigar.

O limite é por número de tentativas, e não um prazo fixo (TTL), porque assim uma queda do banco ou
dos workers não queima as tentativas: o tempo parado não conta, só as tentativas que de fato
aconteceram. Os quatro valores vêm de variáveis de ambiente (veja [configuração](#configuração)),
e o script de cenários usa valores curtos para esgotar as tentativas em segundos.

## A referência que chega acorda a pendente

O backoff serve para quando a referência ainda não existe. Mas, se uma pendente já está esperando
4 minutos pela próxima tentativa e a referência chega agora, não faz sentido esperar esses 4
minutos. Por isso, toda vez que uma transação termina, as pendentes que esperam por ela vencem na
hora:

- quando a submissão ou o worker de pendentes deixa uma transação `PROCESSED` ou `REJECTED`;
- quando o worker de pendentes rejeita uma pendente por tentativas esgotadas ou por
  `AMOUNT_OUT_OF_RANGE`, o que acorda, por exemplo, um `ROLLBACK` que esperava aquele `REFUND`;
- quando o consumidor da fila grava uma transação como `FAILED`.

Uma transação que só passa a esperar a própria referência não acorda ninguém, porque ainda não
terminou.

Acordar é zerar o `next_reference_attempt_at` das pendentes do mesmo provedor cuja referência é a
transação que terminou (`makeWaitingReferencesDue`). Isso acontece na mesma transação SQL que
termina a referência, então só vale depois do `COMMIT`, e o worker pega essas pendentes na rodada
seguinte, em menos de um segundo.

O `UPDATE` usa `FOR UPDATE SKIP LOCKED`. Se uma pendente estiver travada por outro worker naquele
instante, ela é pulada, e a submissão nunca espera por ela. A pendente pulada segue o horário que
tinha: perde só a velocidade, nunca a correção. Um índice parcial por provedor e referência, só nas
pendentes, deixa essa busca rápida, já que ela roda em toda transação que termina.

Acordar uma pendente que outro worker reservou é seguro. O lease é só uma otimização, e a garantia
vem da wallet travada e da releitura da transação, explicadas acima.

## As colunas novas

A migration `add_pending_reference_attempts` acrescenta duas colunas à `wager_transactions`:

| Coluna | O que é |
|---|---|
| `reference_attempts` | Quantas tentativas já falharam por falta da referência. Começa em 0 |
| `next_reference_attempt_at` | Quando a próxima tentativa pode acontecer. Vazia significa "agora" |

E as garantias no banco:

| Garantia | Como |
|---|---|
| Tentativas nunca negativas | `CHECK (reference_attempts >= 0)` |
| Só transações com referência têm tentativas | `CHECK` de que, sem referência, as duas colunas ficam vazias |
| Fora de `PENDING_REFERENCE`, nada agendado | `CHECK` de que `next_reference_attempt_at` é vazia nos outros estados |
| Tentativas só sobem | A trigger de `UPDATE` da tabela ganhou essa regra |
| Busca rápida das vencidas | O índice parcial das pendentes passou a ser por `next_reference_attempt_at` e `created_at` |
| Busca rápida de quem espera uma transação | O índice parcial `wager_transactions_pending_by_reference`, por provedor e referência, de uma migration própria |

Coloquei as colunas na própria `wager_transactions`, e não numa tabela à parte, porque as tentativas
fazem parte da regra de negócio da transação: é o domínio que decide quando desistir e com qual
código (`WagerTransaction.recordMissingReference`). Uma tabela à parte teria que ser mantida em
sincronia com o estado da transação, e o `CHECK` de "nada agendado fora de pendente" não poderia
existir.

## Origem dos eventos

Os eventos gerados pelo worker usam o id da transação como `correlationId` e `causationId`. O
pedido original pode ter chegado minutos antes, e o `correlationId` dele não fica gravado na
transação. O id da transação liga os eventos do worker ao evento de pendente e à consulta pela API.

## Limitações

- **O pedido original perde a correlação.** Explicado em [origem dos eventos](#origem-dos-eventos).
- **Uma pendente travada por um bug volta a cada lease.** Se o processamento de uma transação
  sempre lançar um erro inesperado, que não seja de negócio, ela volta a cada 30 segundos, sem somar
  tentativa, e o motivo aparece no log a cada vez. Preferi isso a rejeitar por um erro que não é de
  negócio.

## Configuração

| Variável | Padrão | O que é |
|---|---|---|
| `PENDING_REFERENCE_MAXIMUM_ATTEMPTS` | `10` | Tentativas antes de rejeitar |
| `PENDING_REFERENCE_INITIAL_DELAY_MILLISECONDS` | `1000` | O primeiro intervalo |
| `PENDING_REFERENCE_MAXIMUM_DELAY_MILLISECONDS` | `300000` | O maior intervalo. Não pode ser menor que o primeiro |
| `PENDING_REFERENCE_LEASE_SECONDS` | `30` | Quanto tempo uma pendente reservada fica longe dos outros workers |
| `PENDING_REFERENCE_POLL_INTERVAL_MILLISECONDS` | `500` | Quanto tempo o worker espera quando não acha nada |

## Onde cada peça fica

| Peça | Pasta |
|---|---|
| `recordMissingReference` e `ReferenceRetryPolicy` | `src/modules/wagering/domain/` |
| `RetryPendingReferencesUseCase` | `src/modules/wagering/application/use-cases/` |
| `PendingReferenceStorePort` | `src/modules/wagering/application/ports/` |
| `MikroOrmPendingReferenceStore` | `infrastructure/database/repositories/` |
| `PendingReferenceRetryLoop` | `infrastructure/scheduling/` |
| As variáveis | `infrastructure/configuration/worker/` |

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/modules/wagering/domain/entities/wager-transaction.spec.ts` | A contagem, o backoff, o limite, os dois códigos de rejeição e que só uma pendente aceita tentativa |
| `tests/unit/modules/wagering/application/use-cases/retry-pending-references/retry-pending-references.use-case.spec.ts` | Cada resultado da tentativa, os eventos, a transação que já terminou e a falha de uma transação sem derrubar o lote |
| `tests/integration/database/schema/wager-transactions.integration.spec.ts` | Cada garantia nova no banco |
| `tests/integration/database/migrations.integration.spec.ts` | A migration sobe, desce e mantém a trigger original quando desfeita |
| `tests/integration/wagering/pending-reference-retry.integration.spec.ts` | Com o Postgres: a reserva, o lease, duas reservas simultâneas, dois workers sobre a mesma pendente, um `REFUND` e um `ROLLBACK` da mesma `BET`, a troca de worker depois de uma queda, a referência chegando no meio da tentativa, a pendente acordada pela referência e a pendente travada que é pulada sem espera |
| `tests/scenarios/api-scenarios.ts` | Com as APIs e os workers de verdade: cada tipo chegando antes da referência, a pendente agendada para daqui a uma hora aplicada em segundos quando a referência chega, o limite esgotado com o evento na fila de eventos, 60 pendentes disputadas por três workers, um worker morto com `kill -9` no meio e o Postgres parado |
