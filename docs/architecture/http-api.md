# API HTTP

A API é a entrada HTTP dos casos de uso. Ela valida o pedido, chama o caso de uso e transforma o
resultado em resposta. Nenhuma regra de negócio fica nos controllers.

## Rotas

| Rota | Caso de uso | Scope |
|---|---|---|
| `POST /wallets` | `OpenWalletUseCase` | `wallets:write` |
| `GET /wallets/:walletId` | `GetWalletUseCase` | `wallets:read` |
| `GET /wallets/:walletId/ledger?cursor=...&limit=50` | `ListWalletLedgerUseCase` | `wallets:read` |
| `POST /wallets/:walletId/reconciliation` | `ReconcileWalletUseCase` | `reconciliation:run` |
| `POST /wagering/transactions` | `SubmitWagerTransactionUseCase` | `wagering:write` |
| `GET /wagering/transactions/:transactionId` | `GetWagerTransactionUseCase` | `wagering:read` |
| `GET /providers/:providerId/wagering/transactions/:externalTransactionId` | `FindProviderWagerTransactionUseCase` | `wagering:read` |

Os health checks e o `GET /metrics` continuam abertos, como está em
[health checks e documentação da API](health-and-api-documentation.md). A reconciliação está
explicada em [reconciliação](reconciliation.md): ela responde `200` também quando acha uma
divergência, com `consistent: false`, porque a conferência funcionou.

O `POST /wallets` fica no contexto de apostas (`wagering/adapters/inbound/http/`), porque a abertura
cria a transação `OPENING`, e `wallet/` não pode conhecer `wagering/`. As consultas da wallet ficam
em `wallet/adapters/inbound/http/`. As duas rotas usam o mesmo formato de resposta da wallet.

## Status HTTP

O desafio pede que o provedor consiga decidir o que fazer só pelo status, sem ler a mensagem. Por
isso cada situação tem um status próprio, e ele é o mesmo em todas as rotas:

| Situação | HTTP | Exemplos de código | O provedor pode reenviar? |
|---|---|---|---|
| Transação processada | `200` | `status: PROCESSED` | Não precisa. Reenviar devolve a mesma resposta |
| Wallet aberta | `201` | | Não precisa |
| Aceita, esperando a referência | `202` | `status: PENDING_REFERENCE` | Não precisa. O worker de pendentes tenta de novo e o resultado final aparece na consulta e no replay |
| Pedido inválido | `400` | `INVALID_REQUEST`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_AMOUNT`, `INVALID_CURRENCY`, `REFERENCE_REQUIRED`, `INVALID_CURSOR` | Não. Corrija o pedido |
| Sem credencial | `401` | `AUTH_UNAUTHENTICATED` | Sim, com outra credencial |
| Sem permissão | `403` | `AUTH_FORBIDDEN`, `AUTH_PROVIDER_MISMATCH` | Não |
| Não existe | `404` | `WALLET_NOT_FOUND`, `TRANSACTION_NOT_FOUND`, `ROUTE_NOT_FOUND` | Não |
| Conflito | `409` | `IDEMPOTENCY_KEY_CONFLICT`, `EXTERNAL_TRANSACTION_CONFLICT`, `WALLET_ALREADY_EXISTS` | Não. Não é replay |
| Payload grande demais | `413` | `PAYLOAD_TOO_LARGE` | Não |
| Rejeitada por regra de negócio | `422` | `status: REJECTED` com o `failureCode` | Reenviar devolve a mesma rejeição |
| Erro inesperado | `500` | `INTERNAL_ERROR` | Sim, com a mesma chave |
| Falha passageira de infraestrutura | `503` | `TEMPORARILY_UNAVAILABLE`, com o header `Retry-After` | Sim, com a mesma chave |

O `422` também responde `AMOUNT_OUT_OF_RANGE`, sem gravar nada, quando um crédito passaria do maior
saldo possível. O pedido é válido, mas a regra de negócio não deixa aplicá-lo. Uma transação que
esperava a referência já está gravada, então, nesse caso, ela termina `REJECTED` com o
`failureCode` `AMOUNT_OUT_OF_RANGE`, e a consulta mostra isso.

Reenviar com a mesma chave depois de um `500` ou `503` é seguro: se a transação foi confirmada antes
da falha, o reenvio é um replay; se não foi, ela é processada agora.

Uma transação `FAILED` responde `500`. A API não produz esse estado: ele vem do consumidor da fila,
quando uma mensagem esgota as tentativas. Um pedido pela API com a mesma chave devolve esse
resultado.

### Formato do erro

Todo erro tem o mesmo corpo:

```json
{
  "code": "INVALID_REQUEST",
  "message": "The body of the request is invalid",
  "details": [{ "field": "money.amount", "message": "Invalid input: expected string, received number" }]
}
```

O `code` é estável e é o que o provedor deve usar. A `message` é para quem lê, e o `details` só
aparece em erros de validação. Um erro inesperado nunca mostra a mensagem original, só
`Unexpected error`, para não vazar detalhes internos.

A tradução fica no `HttpErrorFilter` (`shared/adapters/inbound/http/errors/`), que olha só o `code` do
erro. Ele não importa as classes de erro dos módulos: a tabela de códigos para status fica em
`http-status-by-error-code.ts`.

### Falha passageira

Quando o Postgres não responde, o erro não chega como uma exceção própria do MikroORM: com a conexão
recusada, chega um `AggregateError` com `code: ECONNREFUSED`. Por isso a infraestrutura olha a classe
e também o código do erro, e transforma em `TemporarilyUnavailableError`:

| O que | Exemplos |
|---|---|
| Exceções do MikroORM | `ConnectionException`, `DeadlockException`, `LockWaitTimeoutException` |
| Erros de rede | `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND` |
| Estados do Postgres | Classe `08` (conexão), `40001`, `40P01`, `55P03`, `57P01` a `57P03` |

Isso acontece na unidade de trabalho e nos leitores, então todas as rotas respondem `503` do mesmo
jeito.

## Validação

O corpo, os parâmetros do caminho e a query são validados com o Zod, que o projeto já usa na
configuração. A regra de validação também gera o schema do Swagger (`z.toJSONSchema`), então a
documentação e a validação nunca divergem.

| Regra | Por quê |
|---|---|
| Campos a mais são recusados | Um erro de digitação, como `amout`, não passa calado |
| O valor do dinheiro precisa ser texto | `{ "amount": 25 }` é recusado. O desafio proíbe `number` para dinheiro |
| Textos de 1 a 255 caracteres | Limita o que entra no banco e nos índices |
| `walletId` e `transactionId` em UUID | Um id inválido vira `400`, e não um erro do Postgres |
| `kind` só com os tipos que um provedor pode enviar | O `OPENING` é recusado já na entrada |

A validação de formato fica na API. A regra do dinheiro (duas casas, sem negativo, sem notação
científica) continua no `Money`, e a regra de referência por tipo continua na `WagerTransaction`. A
API só repassa esses erros com o status certo.

## Idempotency-Key

O header `Idempotency-Key` é obrigatório no `POST /wagering/transactions`. Sem ele, ou com mais de 255
caracteres, a resposta é `400 IDEMPOTENCY_KEY_REQUIRED`. O valor recomendado é
`{providerId}:{externalTransactionId}`. Como a chave é única por provedor, a mesma chave de outro
provedor é outra transação.

O header não entra no hash do payload. O replay e o conflito estão explicados em
[submissão de transação](wager-submission.md#idempotência).

## Correlation id

Toda requisição tem um correlation id. Ele vem do header `x-correlation-id`; se o header não vier,
estiver vazio ou tiver mais de 128 caracteres, a API gera um novo. O valor volta no mesmo header da
resposta, inclusive nos erros, e vai para os eventos da outbox e para todo log da requisição (veja
[observabilidade](observability.md)).

Quem faz isso é o `CorrelationIdMiddleware` (`shared/adapters/inbound/http/correlation/`), que roda antes
de qualquer rota.

## Ledger paginado

O ledger é listado do lançamento mais antigo para o mais novo. A página padrão tem 50 lançamentos, e
a máxima tem 100.

O cursor é opaco: é um JSON com a última versão lida, em base64url. Ele é estável porque os
lançamentos nunca mudam e a versão nunca pula. Uma página já lida volta sempre igual, e os
lançamentos novos aparecem depois do último cursor. A API recusa um cursor que ela não gerou com
`400 INVALID_CURSOR`. Para isso, ela confere que o cursor recebido é exatamente o que ela geraria
para aquela versão.

## Autenticação

A autenticação está desligada, mas as regras de vínculo com o provedor já estão nos casos de uso e
passam a valer quando ela for ligada:

| Rota | Regra |
|---|---|
| `POST /wagering/transactions` | O `providerId` do corpo precisa ser o provedor autenticado. Senão, `403 AUTH_PROVIDER_MISMATCH`, e nada é gravado |
| `GET /providers/:providerId/...` | O `:providerId` precisa ser o provedor autenticado. Senão, `403 AUTH_PROVIDER_MISMATCH` |
| `GET /wagering/transactions/:transactionId` | Uma transação de outro provedor responde `404`, para não revelar que o id existe |

Cada rota exige o seu scope com o `@RequiredScopes`. O desenho completo está em
[autenticação](authentication.md).

## Onde cada peça fica

| Peça | Pasta |
|---|---|
| Filtro de erros e tabela de status | `src/shared/adapters/inbound/http/errors/` |
| Validação com o Zod | `src/shared/adapters/inbound/http/validation/` |
| Schema e resposta do dinheiro | `src/shared/adapters/inbound/http/money/` |
| Correlation id | `src/shared/adapters/inbound/http/correlation/` |
| Documentação comum das rotas protegidas | `src/shared/adapters/inbound/http/openapi/` |
| Consultas da wallet | `src/modules/wallet/adapters/inbound/http/` |
| Abertura da wallet e transações | `src/modules/wagering/adapters/inbound/http/` |
| Leitores do banco | `infrastructure/database/readers/` |

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/shared/adapters/inbound/http/` | O filtro de erros com cada código, a validação, o correlation id e o dinheiro |
| `tests/unit/modules/*/adapters/inbound/http/` | O cursor, os schemas de cada rota e o formato de cada resposta |
| `tests/end-to-end/wagering-api-authentication.end-to-end.spec.ts` | A API com a autenticação ligada: `401`, `403` por scope, `403` por provedor e o `404` que esconde a transação de outro provedor |
| `tests/scenarios/api-scenarios.ts` | A API de verdade, em três instâncias, contra o Postgres. Explicado em [testes](testing.md) |
