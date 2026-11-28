# Transação de aposta

A `WagerTransaction` representa cada operação que um provedor de jogos manda: aposta, prêmio,
perda, estorno e rollback, além da abertura interna da wallet. Ela fica em
`src/modules/wagering/domain/` e guarda o que foi pedido, em que estado a transação está e o
resultado que precisa ser devolvido igual num replay.

O domínio não depende de banco nem de framework. Ele usa o `Money` do `shared/` e a
`LedgerDirection` da wallet, porque o contexto de apostas pode conhecer a wallet. O contrário não
acontece.

## Estados

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PENDING_REFERENCE
    PENDING --> PROCESSED
    PENDING --> REJECTED
    PENDING --> FAILED
    PENDING_REFERENCE --> PROCESSED
    PENDING_REFERENCE --> REJECTED
    PENDING_REFERENCE --> FAILED
    PROCESSED --> [*]
    REJECTED --> [*]
    FAILED --> [*]
```

| Estado | Significado |
|---|---|
| `PENDING` | Aceita, ainda não aplicada |
| `PENDING_REFERENCE` | Esperando a transação que ela referencia chegar |
| `PROCESSED` | Aplicada. Terminal |
| `REJECTED` | Recusada por uma regra de negócio. Terminal |
| `FAILED` | Erro permanente de infraestrutura. Terminal, e fica registrada para auditoria. Quem grava é o consumidor da fila, quando uma mensagem esgota as tentativas (veja [consumidor da fila](queue-consumer.md#retry-e-limite-de-tentativas)) |

As transições ficam numa tabela (`allowedStatusTransitions`), e um único método privado,
`transitionTo`, confere a tabela antes de mudar o estado. Não usei o padrão State com uma classe
por estado: com cinco estados e regras simples, a tabela mostra tudo num lugar só e é fácil de
testar.

Uma transação em estado terminal nunca muda. Tentar mudar lança `InvalidTransactionStateError`,
porque isso é erro de programação, e não um caminho de negócio. A verificação acontece antes de
qualquer alteração, então nada muda quando a transição é recusada. No banco, uma trigger garante a
mesma regra.

| Método | O que faz |
|---|---|
| `markProcessed` | Vai para `PROCESSED` e guarda o id interno da referência, o saldo observado e a hora |
| `markPendingReference` | Vai para `PENDING_REFERENCE`. Só vale para quem tem referência |
| `recordMissingReference` | Soma uma tentativa sem a referência e agenda a próxima com backoff. Na última, rejeita com `REFERENCE_NOT_FOUND`, ou `REFERENCE_NOT_PROCESSED` se a referência existe mas não terminou. Só vale em `PENDING_REFERENCE` (`NOT_WAITING_FOR_REFERENCE`) |
| `reject` | Vai para `REJECTED` com um código de negócio e, quando existir, o saldo observado |
| `fail` | Vai para `FAILED` com um código de infraestrutura |

## Regras por tipo

Cada tipo tem uma política, guardada num mapa (`wagerTransactionKindPolicies`). A transação
consulta a política, em vez de espalhar `if` por tipo pelo código.

| Tipo | Pode ser enviado pelo provedor | Referência | Pode referenciar | Efeito no saldo | Valor zero |
|---|---|---|---|---|---|
| `OPENING` | Não | Não aceita | Nada | Crédito | Não |
| `BET` | Sim | Não aceita | Nada | Débito | Não |
| `WIN` | Sim | Opcional | `BET` | Crédito | Não |
| `LOSS` | Sim | Opcional | `BET` | Nenhum | Sim |
| `REFUND` | Sim | Obrigatória | `BET` | Crédito | Não |
| `ROLLBACK` | Sim | Obrigatória | `BET`, `WIN` ou `REFUND` | O inverso da referência | Não |

O `create` aplica essas regras e lança erro quando a entrada não serve:

| Situação | Erro | Código |
|---|---|---|
| Tipo `OPENING` enviado de fora | `KindNotSubmittableError` | `KIND_NOT_SUBMITTABLE` |
| Provedor `internal`, reservado para a abertura | `ReservedProviderError` | `RESERVED_PROVIDER` |
| Valor zero (exceto `LOSS`) ou negativo | `InvalidTransactionAmountError` | `INVALID_TRANSACTION_AMOUNT` |
| `REFUND` ou `ROLLBACK` sem referência | `ReferenceRequiredError` | `REFERENCE_REQUIRED` |
| `BET` com referência | `ReferenceNotAllowedError` | `REFERENCE_NOT_ALLOWED` |

Esses erros são entrada inválida: o pedido nem chega a virar transação. É diferente de uma
rejeição, que é uma transação válida recusada por regra de negócio e fica gravada.

O `ledgerDirectionFor` diz para que lado o saldo anda. Para o `ROLLBACK`, a direção é o contrário
da referência: rollback de `BET` é crédito, e rollback de `WIN` ou de `REFUND` é débito. Para o
`LOSS`, que não mexe no saldo, o método lança `NoLedgerEffectError`.

### Abertura da wallet

O `OPENING` não pode ser enviado por provedor, e o `create` recusa esse tipo. A abertura tem uma
factory própria, `createOpening`, usada só pelo caso de uso de criação da wallet. Ela preenche os
campos de provedor com valores internos: o provedor `internal` e o id externo
`opening:<walletId>`. O provedor `internal` é recusado no `create`, então nenhum provedor real
consegue colidir com uma abertura.

## Validação da referência

O `evaluateReference` recebe a transação referenciada e responde uma de três coisas: aceita,
esperar ou rejeitar com um código. As conferências seguem esta ordem:

| Ordem | Conferência | Se falhar |
|---|---|---|
| 1 | Mesmo provedor, jogador, wallet e rodada, e não ser a própria transação | `REFERENCE_MISMATCH` |
| 2 | O tipo da referência é permitido para este tipo | `INVALID_REFERENCE_KIND` |
| 3 | Mesma moeda | `CURRENCY_MISMATCH` |
| 4 | Em `REFUND` e `ROLLBACK`, mesmo valor da referência | `AMOUNT_MISMATCH` |
| 5 | A referência está `PROCESSED` | `REFERENCE_NOT_PROCESSED` se ela terminou como `REJECTED` ou `FAILED`; esperar se ela ainda não terminou |

O dono é conferido primeiro de propósito: uma transação de outro jogador nunca deve revelar nada
sobre ela, nem o tipo.

Dois casos ficam fora do domínio, porque dependem de consultar o banco:

- **Referência inexistente:** o caso de uso marca a transação como `PENDING_REFERENCE`, e o
  worker de pendentes tenta de novo. Esgotadas as tentativas, ela é rejeitada com
  `REFERENCE_NOT_FOUND` (veja [referências pendentes](pending-references.md)).
- **Referência já revertida:** o caso de uso pergunta ao banco, com a wallet travada, e rejeita com
  `ALREADY_REVERSED`. O índice único `wager_transactions_single_reversal` continua como última
  barreira.

Os detalhes estão em [submissão de transação](wager-submission.md).

## Códigos de falha

Toda rejeição carrega um código estável, para o provedor decidir o que fazer sem ler mensagem de
erro.

| Código | Quando | O que o provedor faz |
|---|---|---|
| `INSUFFICIENT_FUNDS` | Aposta maior que o saldo | Desiste ou espera mais saldo |
| `REVERSAL_WOULD_OVERDRAW` | Rollback que deixaria o saldo negativo | Investiga; é diferente de aposta sem saldo |
| `REFERENCE_NOT_FOUND` | A referência não apareceu depois de todas as tentativas | Confere a referência. Reenviar o mesmo pedido devolve a mesma rejeição |
| `REFERENCE_MISMATCH` | A referência é de outro jogador, wallet ou rodada | Corrige o payload |
| `REFERENCE_NOT_PROCESSED` | A referência foi rejeitada ou falhou, ou não terminou até as tentativas acabarem | Desiste; não há o que reverter |
| `INVALID_REFERENCE_KIND` | Tipo de referência não permitido, como `REFUND` de um `WIN` | Corrige o payload |
| `ALREADY_REVERSED` | A referência já foi revertida | Desiste; a reversão já aconteceu |
| `AMOUNT_MISMATCH` | Reversão com valor diferente da referência | Corrige o payload |
| `CURRENCY_MISMATCH` | Moeda diferente da wallet ou da referência | Corrige o payload |
| `WALLET_OWNER_MISMATCH` | A wallet é de outro jogador | Corrige o payload |
| `AMOUNT_OUT_OF_RANGE` | Uma transação que esperava a referência passaria do maior saldo possível quando fosse aplicada | Investiga; a wallet chegou ao limite |
| `PROCESSING_FAILED` | Erro permanente de infraestrutura (`FAILED`) | Fala com o suporte |

Os códigos de negócio (`RejectionCode`) e o de infraestrutura (`InfrastructureFailureCode`) são
tipos separados. O `reject` só aceita os de negócio, e o `fail` só aceita o de infraestrutura, então
o compilador não deixa misturar.

A wallet de outro jogador é uma rejeição gravada, com `WALLET_OWNER_MISMATCH`. Já a wallet que não
existe não vira transação, porque a chave estrangeira exige a wallet: o caso de uso responde
`WALLET_NOT_FOUND`. Essa e as outras respostas que não viram transação estão em
[submissão de transação](wager-submission.md#o-que-não-vira-transação-gravada).

## Resultado guardado para o replay

O desafio diz que repetir uma operação devolve o resultado original, inclusive o saldo daquele
momento. Por isso, a transação guarda o saldo observado (`observedBalance`): no `markProcessed`,
sempre, e no `reject`, quando ele existir. Num replay, a resposta é montada com o que está gravado,
e nunca recalculada.

## Hash do payload

O `canonicalizeWagerTransactionPayload` monta o JSON canônico dos campos de negócio, que depois
vira o `payloadHash`. As regras são:

- só entram os campos de negócio: `providerId`, `externalTransactionId`, `playerId`, `walletId`,
  `roundId`, `gameId`, `kind`, `money` e `referenceExternalTransactionId`. O header
  `Idempotency-Key`, o `messageId` e outros dados de transporte ficam de fora;
- as chaves são ordenadas em ordem alfabética, inclusive dentro de `money`;
- o valor vai no formato do `Money` (`"25"` vira `"25.00"`), para que duas formas de escrever o
  mesmo valor deem o mesmo hash;
- uma referência ausente vai como `null`, para que o formato nunca mude.

O hash em si é o SHA-256 desse texto, em hexadecimal minúsculo. Ele é calculado pelo
`hashWagerTransactionPayload`, na camada de aplicação, porque usa o `crypto` da plataforma, e o
domínio não importa nada de fora. A transação só compara hashes, no `matchesPayload`.

A abertura da wallet também tem hash. Os campos dela são montados pelo `describeOpeningPayload`, a
mesma função que o `createOpening` usa, então o hash e a transação nunca divergem.

## Interpretações que adotei

| Regra | Decisão |
|---|---|
| `BET` com referência | Recusada. Uma aposta não depende de outra transação |
| `WIN` e `LOSS` | Referência opcional, mas, se vier, precisa ser uma `BET` válida da mesma rodada |
| `LOSS` com valor zero | Aceito. Uma perda só registra o resultado, e o provedor pode mandar `0.00` |
| Reversão única | Uma referência só pode ser revertida uma vez, por qualquer tipo de reversão. Um `REFUND` e depois um `ROLLBACK` da mesma `BET` creditariam duas vezes. Rollback de um `REFUND` continua permitido, porque a referência é outra |
| Referência ainda em andamento | A transação espera, e não é rejeitada, porque a referência ainda pode ser processada |

## O que mudei em relação ao esqueleto do desafio

| Mudança | Por quê |
|---|---|
| `observedBalance` na transação | Para o replay devolver o saldo daquele momento sem recalcular |
| `reject` recebe o saldo observado, opcional | Mesmo motivo; nem toda rejeição tem saldo, como a de referência não encontrada |
| `markProcessed` recebe um objeto com referência, saldo e hora | O esqueleto passa a referência e a hora. Agrupar evita erro de ordem nos argumentos |
| `createOpening` separado do `create` | Para que o `OPENING` nunca entre pelo caminho do provedor |
| `evaluateReference` e `isReversal` | Deixam no domínio as regras de referência, em vez de espalhá-las pelo caso de uso |
| Tipos e estados como objetos constantes, não `enum` | O mesmo motivo da `LedgerDirection`: JavaScript comum, que aceita direto o texto do banco |

## Eventos

Uma transação processada, rejeitada ou esperando a referência gera os eventos
`WagerTransactionProcessed`, `WagerTransactionRejected` e `WagerTransactionPendingReference`. Eles
estão explicados em [eventos de integração](integration-events.md).

## No banco e nos casos de uso

A tabela `wager_transactions` guarda as transações, com os `UNIQUE` de idempotência e de reversão única, os
`CHECK` dos tipos, estados e códigos e a trigger que impede mudar uma transação terminal. Ela está
explicada em [schema do banco](database-schema.md).

O caso de uso que aplica a transação está em [submissão de transação](wager-submission.md), e o
worker que tenta de novo as pendentes está em [referências pendentes](pending-references.md).
