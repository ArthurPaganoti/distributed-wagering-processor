# Money

O `Money` representa qualquer valor em dinheiro do sistema: saldo, aposta, prêmio, estorno. Ele
fica em `src/shared/domain/money/`, porque é usado pela wallet e pelas apostas.

## Por que não usar `number`

O `number` do JavaScript é ponto flutuante. Nele, `0.1 + 0.2` dá `0.30000000000000004`. Num
sistema financeiro, isso vira centavos aparecendo e sumindo. Por isso o desafio proíbe `number`
para dinheiro, e o `Money` nunca usa.

## Como o valor é guardado

Por dentro, o valor é um `bigint` em centavos: `"25.00"` vira `2500n`.

- É exato: somar e subtrair inteiros nunca perde precisão, e o `bigint` não tem limite de tamanho.
- É nativo do JavaScript, sem biblioteca.
- As duas casas decimais ficam garantidas por construção.

O enunciado sugere um `Decimal`. Também considerei uma biblioteca decimal, como o `decimal.js`, mas
ela traz modos de arredondamento que o projeto não precisa: aqui não existe divisão nem
porcentagem, só soma e subtração. Com `bigint`, não há o que arredondar.

## Formato nos contratos

O valor entra e sai sempre como string decimal com duas casas, junto com a moeda:

```json
{ "amount": "25.00", "currency": "BRL" }
```

`"25"` e `"25.5"` são aceitos e saem como `"25.00"` e `"25.50"`.

## O que é rejeitado na entrada

| Entrada | Exemplo | Motivo |
|---|---|---|
| Texto vazio ou com espaços | `""`, `" 25.00 "` | Não é um valor |
| NaN e Infinity | `"NaN"`, `"Infinity"` | Não são valores finitos |
| Notação científica | `"1e3"` | Ambígua num contrato financeiro |
| Mais de duas casas | `"25.001"` | Não existe fração de centavo |
| Negativo | `"-25.00"` | Valores de entrada são sempre positivos; a direção vem da operação |
| Separadores e sinais | `"25,00"`, `"1,000.00"`, `"+25"` | Um formato só, sem ambiguidade |
| Mais de 18 dígitos inteiros | `"1000000000000000000.00"` | Limite do tipo `NUMERIC(20,2)` do banco |
| Valor que não é texto | `25` | O contrato exige string |
| Moeda fora do padrão ISO-4217 | `"brl"`, `"BR"` | Precisa ser três letras maiúsculas |

Uma entrada com mais de duas casas é rejeitada, e não arredondada. Arredondar em silêncio mudaria
o valor que o provedor mandou. Os testes cobrem essa política: valores como `"25.005"` e `"25.999"` são
recusados, e somar mil vezes `"0.01"` dá exatamente `"10.00"`.

## Operações

| Operação | O que faz |
|---|---|
| `add` e `subtract` | Somam e subtraem. Lançam `CurrencyMismatchError` se as moedas forem diferentes e `MoneyAmountOutOfRangeError` se o resultado passar do limite |
| `negate` | Inverte o sinal, usado para calcular o efeito contrário de uma operação |
| `isZero`, `isPositive` e `isNegative` | Dizem o sinal do valor |
| `isLessThan` | Compara dois valores da mesma moeda |
| `equals` | Diz se valor e moeda são iguais. Moedas diferentes nunca são iguais |
| `amount` | O valor como texto, sempre com duas casas, como `"25.50"` |
| `toJSON` e `toString` | Devolvem o formato do contrato e um texto como `25.50 BRL` |

O `Money` é imutável: toda operação devolve uma instância nova, e a original nunca muda.

Resultados negativos são possíveis por dentro, por exemplo saldo menos aposta. Quem garante que o
saldo nunca fica negativo é a wallet e também o banco, com o `CHECK (balance >= 0)`.

O limite de 18 dígitos inteiros vale também para os resultados, e não só para a entrada. Se uma
soma ou subtração passar de `999999999999999999.99`, para cima ou para baixo, o `Money` lança
`MoneyAmountOutOfRangeError`. Assim, todo `Money` que existe cabe no banco, e um crédito acima do
limite é recusado na wallet, em vez de virar um erro do Postgres na hora de gravar.

## Como vai para o banco

Valor e moeda ficam em colunas separadas, como o desafio permite:

| Coluna | Tipo | Por quê |
|---|---|---|
| Valor | `NUMERIC(20,2)` | Decimal exato do Postgres, com duas casas. Cabe até 18 dígitos inteiros, o mesmo limite do `Money` |
| Moeda | `CHAR(3)` | Código ISO-4217 |

Na leitura, o Postgres devolve o `NUMERIC` como string (`"25.00"`), que vira `Money` de novo pelo
`Money.from`. O valor nunca passa por `number`, nem na ida nem na volta. O mapeamento no MikroORM
está em [persistência](persistence.md#mapeamento-do-money).

## Moeda

O desafio permite assumir uma moeda só (BRL), mas o modelo continua multimoeda. Toda operação entre
moedas diferentes é recusada, e isso é testado.

## Erros

Os erros do `Money` herdam de `DomainError` (`src/shared/errors/`), que carrega um código estável e
legível por máquina:

| Erro | Código |
|---|---|
| `InvalidMoneyAmountError` | `INVALID_AMOUNT` |
| `InvalidCurrencyError` | `INVALID_CURRENCY` |
| `CurrencyMismatchError` | `CURRENCY_MISMATCH` |
| `MoneyAmountOutOfRangeError` | `AMOUNT_OUT_OF_RANGE` |

`INVALID_AMOUNT` e `INVALID_CURRENCY` são erros de entrada: o pedido nem chega a virar transação.
`CURRENCY_MISMATCH` também é um código de rejeição de transação, usado quando a moeda da operação é
diferente da moeda da wallet ou da referência. Os códigos de rejeição estão em
[transação de aposta](wager-transaction.md#códigos-de-falha).
