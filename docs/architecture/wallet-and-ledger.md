# Wallet e ledger

A `Wallet` guarda o saldo de um jogador numa moeda. O `WalletLedgerEntry` é o lançamento do
ledger: o registro de cada movimento que prova esse saldo. Os dois ficam em
`src/modules/wallet/domain/` e não dependem de banco, de framework nem do contexto de apostas.

## A regra principal

O saldo só muda por `debit` ou `credit`, e os dois sempre devolvem o lançamento correspondente.
Não existe outro jeito de alterar o saldo. Assim, saldo e ledger nunca se separam: todo movimento
tem um lançamento, e todo lançamento corresponde a um movimento.

Somando os lançamentos de uma wallet, do primeiro ao último, chega-se exatamente ao saldo dela.
Os testes conferem isso.

## Wallet

| Operação | O que faz |
|---|---|
| `open` | Abre a wallet com `version` 1. A moeda da wallet é a moeda do saldo inicial |
| `debit` | Tira o valor do saldo, sobe a `version` e devolve um lançamento `DEBIT` |
| `credit` | Soma o valor ao saldo, sobe a `version` e devolve um lançamento `CREDIT` |
| `rehydrate` | Reconstrói a wallet a partir do banco, sem validar de novo |

Os campos seguem o modelo do desafio: `id`, `playerId`, `currency`, `balance`, `version`,
`createdAt` e `updatedAt`. Saldo, versão e data de alteração só são lidos de fora, nunca escritos.

### Abertura

Quando o saldo inicial é maior que zero, o `open` devolve também o lançamento `CREDIT` de
abertura, de zero até o saldo inicial, com `version` 1. Esse lançamento aponta para a transação
interna `OPENING`, que o caso de uso de criação da wallet vai gravar junto, na mesma transação SQL.

Por isso o `open` recebe os identificadores desse lançamento (`openingMovement`) e devolve
`{ wallet, openingEntry }`. Com saldo inicial zero, não existe movimento, então não existe
lançamento nem transação `OPENING`.

### O que é recusado

| Situação | Erro | Código |
|---|---|---|
| Débito maior que o saldo | `InsufficientFundsError` | `INSUFFICIENT_FUNDS` |
| Valor em outra moeda | `CurrencyMismatchError` | `CURRENCY_MISMATCH` |
| Valor zero ou negativo | `NonPositiveAmountError` | `NON_POSITIVE_AMOUNT` |
| Saldo inicial negativo | `NegativeInitialBalanceError` | `NEGATIVE_INITIAL_BALANCE` |
| Saldo inicial positivo sem os dados do lançamento de abertura | `OpeningMovementRequiredError` | `OPENING_MOVEMENT_REQUIRED` |
| Crédito que levaria o saldo acima de `999999999999999999.99` | `MoneyAmountOutOfRangeError` | `AMOUNT_OUT_OF_RANGE` |

Quando uma operação é recusada, nada muda: saldo, versão e data de alteração ficam como estavam.

Débito que leva o saldo exatamente a zero é aceito. Débito de `100.00` numa wallet com `100.00`
deixa o saldo em `0.00`.

### Versão

A `version` começa em 1 na abertura e sobe 1 a cada movimento. Como todo movimento tem valor maior
que zero, a versão só sobe quando o saldo muda, como o desafio pede.

Cada lançamento guarda a versão que a wallet passou a ter depois dele. No banco, essa coluna vai
ter um `UNIQUE (wallet_id, wallet_version)`. Se algum dia duas operações concorrentes partirem do
mesmo saldo, as duas vão tentar gravar a mesma versão, e o banco recusa a segunda. É uma segunda
barreira contra lost update, além do lock por wallet.

## WalletLedgerEntry

| Campo | O que guarda |
|---|---|
| `id` | Identificador do lançamento |
| `walletId` | A wallet movimentada |
| `transactionId` | A transação que causou o movimento |
| `direction` | `DEBIT` ou `CREDIT` |
| `money` | O valor do movimento, sempre maior que zero |
| `balanceBefore` e `balanceAfter` | O saldo antes e depois |
| `walletVersion` | A versão da wallet depois do movimento |
| `createdAt` | Quando o movimento aconteceu |

O `create` confere tudo antes de criar o lançamento:

- o valor é maior que zero;
- valor, saldo antes e saldo depois estão na mesma moeda;
- a conta fecha: `balanceBefore + money = balanceAfter` no crédito e
  `balanceBefore - money = balanceAfter` no débito;
- o saldo depois não é negativo;
- a versão é um inteiro maior ou igual a 1.

O `rehydrate` reconstrói um lançamento já gravado sem conferir de novo, como o desafio pede. O
`isBalanced` diz se a conta do lançamento fecha, o que serve para conferir o que veio do banco, por
exemplo na reconciliação.

### Imutável de verdade

O lançamento não tem nenhum campo que possa mudar nem método que altere seu estado. Além disso, a
instância é congelada com `Object.freeze`: tentar mudar um campo ou acrescentar outro lança erro.
As datas recebidas são copiadas, para que ninguém mude o lançamento por fora alterando o `Date`
original.

No banco, a imutabilidade vai ser garantida por uma trigger que recusa `UPDATE` e `DELETE`.

## Aposta sem saldo e reversão sem saldo

O desafio pede códigos diferentes para uma aposta sem saldo (`INSUFFICIENT_FUNDS`) e para uma
reversão que deixaria o saldo negativo (`REVERSAL_WOULD_OVERDRAW`).

A wallet não sabe se um débito é uma aposta ou uma reversão, e nem deveria saber, porque isso é
assunto do contexto de apostas. Por isso ela só lança `InsufficientFundsError`. O caso de uso de
apostas, que sabe o tipo da transação, traduz esse erro para o código certo. Assim, `wallet/`
continua sem conhecer `wagering/`.

## O que mudei em relação ao esqueleto do desafio

O desafio diz que nomes e assinaturas podem ser adaptados, desde que as garantias continuem. Mudei
três coisas:

| Mudança | Por quê |
|---|---|
| O `open` devolve `{ wallet, openingEntry }`, e não só a `Wallet` | Para que nenhum saldo inicial exista sem o lançamento correspondente |
| O lançamento tem o campo `walletVersion` | É a segunda barreira contra lost update, explicada em [Versão](#versão) |
| `LedgerDirection` é um objeto constante com um tipo, e não um `enum` do TypeScript | Funciona igual nos testes e no código, mas é JavaScript comum: não gera código extra e aceita direto o texto gravado no banco (`'DEBIT'` e `'CREDIT'`) |

## Por que os identificadores vêm de fora

O domínio não gera ids nem lê o relógio. Quem cria a wallet ou o movimento passa o id do
lançamento, o id da transação e a data. Isso deixa o domínio previsível e fácil de testar, e quem
decide como gerar ids e datas é a camada de aplicação.

## Evento

Cada lançamento gera um `WalletBalanceChanged`, com o saldo antes e depois e a versão da wallet. Ele
está explicado em [eventos de integração](integration-events.md).

## O que vem depois

Este passo é só o domínio. O resto chega junto com os casos de uso:

- as tabelas e as constraints: `UNIQUE (player_id, currency)`, para no máximo uma wallet por
  jogador e moeda; `CHECK (balance >= 0)`; a conta do lançamento; `UNIQUE (wallet_id,
  transaction_id)`, para no máximo um lançamento por transação; e `UNIQUE (wallet_id,
  wallet_version)`;
- a trigger de imutabilidade do ledger;
- o `SELECT ... FOR UPDATE` por wallet.

A regra de uma wallet por jogador e moeda fica no banco, e não na `Wallet`, porque uma wallet
sozinha não sabe se já existe outra. Só o banco enxerga todas, inclusive entre várias instâncias.
