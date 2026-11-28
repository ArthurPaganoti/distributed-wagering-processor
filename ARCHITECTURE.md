# ARCHITECTURE

Resumo das decisões técnicas do **Distributed Wagering Processor**. Cada tópico diz o que foi
decidido e por quê, e aponta para o documento com a explicação completa em `docs/`.

## Autenticação

A autenticação não foi implementada, de propósito. O desafio diz que ela não vale pontos e não
deve competir com correção financeira, concorrência e idempotência.

O desenho que eu adotaria: cada provedor seria um client OAuth2 no Keycloak, autenticado por
Client Credentials. A API validaria o token localmente e garantiria que o provedor do token é o
mesmo provedor da operação.

O ponto de extensão já está no código: a porta `ProviderIdentityPort`, um adapter que hoje trata
todo chamador como confiável e o `AuthenticationGuard`, que passa por todas as rotas e respeita o
`@Public()`. Para ligar a autenticação de verdade, basta trocar o adapter. Com a autenticação
desligada, a aplicação avisa no log e se recusa a subir em produção.

Mensagens da fila são tratadas como canal interno confiável, mas passam pelas mesmas validações
de domínio da entrada HTTP.

Detalhes: [docs/architecture/authentication.md](docs/architecture/authentication.md)

## Ambiente local

O `docker-compose.yml` sobe o Postgres e o MiniStack, e um container rápido cria as três filas:
`wager-transactions.fifo`, `wager-transactions-dlq.fifo` e `wagering-events.fifo`.

Usei o **MiniStack** em vez do LocalStack porque, desde março de 2026, o LocalStack só sobe com
conta e token. O MiniStack é gratuito, não pede conta e fala a mesma API da AWS.

As imagens têm versão fixa, as portas são as padrão e tudo roda em UTC. O script das filas pode
rodar de novo a qualquer momento: ele cria o que falta e aplica os atributos do `.env`. A principal limitação é
que o MiniStack guarda as filas em memória.

Detalhes: [docs/architecture/local-environment.md](docs/architecture/local-environment.md)

## Estrutura do código

Arquitetura hexagonal, organizada nas camadas do DDD e por contexto de negócio. Em `src/modules/`
fica um módulo por contexto (`wallet/`, `wagering/` e `health/`), cada um com domínio, casos de
uso e entrada (`presentation/`). Em `src/core/` fica o que todos compartilham, como o `Money`, a
autenticação e o Swagger. Em `infrastructure/`, na raiz do projeto, fica tudo o que fala
com o mundo de fora: banco, filas e configuração.

A regra que importa é a das dependências: o domínio não importa nada de fora, o `core/` não
conhece nenhum módulo, `wallet/` não conhece `wagering/`, e só o módulo raiz e os pontos de entrada
importam da infraestrutura, para montar a aplicação. Mensageria não é um módulo: o consumidor da
fila é uma entrada do contexto de apostas, e a outbox e o SQS ficam na infraestrutura.

Detalhes: [docs/architecture/code-structure.md](docs/architecture/code-structure.md)

## Money

Todo valor em dinheiro é um `Money`, e nunca um `number`, que é ponto flutuante e erra centavos.
Por dentro, o valor é um `bigint` em centavos (`"25.00"` vira `2500n`): exato, nativo e sem
biblioteca. Como o sistema só soma e subtrai, não existe arredondamento.

O valor entra e sai como string com duas casas (`{ "amount": "25.00", "currency": "BRL" }`).
Entradas inválidas são rejeitadas, e não corrigidas: NaN, Infinity, notação científica, mais de
duas casas, negativos e moedas fora do padrão ISO-4217. O `Money` é imutável e recusa operações
entre moedas diferentes e resultados acima de 18 dígitos inteiros, o limite do banco.

No banco, valor e moeda ficam em colunas separadas, como o desafio permite: o valor em
`NUMERIC(20,2)`, que é decimal exato, e a moeda em `CHAR(3)`. Na leitura, o valor volta como string
e vira `Money` de novo, sem passar por `number` em nenhum momento.

Detalhes: [docs/architecture/money.md](docs/architecture/money.md)

## Wallet e ledger

A `Wallet` guarda o saldo, e o ledger guarda cada movimento que prova esse saldo. O saldo só muda
por `debit` ou `credit`, e os dois sempre devolvem o lançamento correspondente, com o saldo antes
e depois. Assim, saldo e ledger nunca se separam.

A wallet nasce com `version` 1, e a versão sobe a cada movimento. Saldo negativo, outra moeda e
valor zero são recusados, e nada muda quando uma operação é recusada. Com saldo inicial maior que
zero, a abertura já devolve o lançamento `CREDIT` da transação interna `OPENING`.

O lançamento é imutável de verdade: confere a própria conta ao ser criado, não tem nada que possa
mudar e é congelado. Ele guarda a versão da wallet depois do movimento, que no banco tem um
`UNIQUE` para barrar lost update mesmo que o lock falhe.

A wallet só conhece `InsufficientFundsError`. Quem transforma isso em `INSUFFICIENT_FUNDS` (aposta)
ou `REVERSAL_WOULD_OVERDRAW` (reversão) é o caso de uso de apostas, para que `wallet/` não conheça
`wagering/`.

A regra de no máximo uma wallet por jogador e moeda fica no banco, com um `UNIQUE (player_id,
currency)`, porque só ele enxerga todas as wallets, inclusive entre várias instâncias.

Detalhes: [docs/architecture/wallet-and-ledger.md](docs/architecture/wallet-and-ledger.md)

## Transação de aposta

A `WagerTransaction` nasce em `PENDING` e termina em `PROCESSED`, `REJECTED` ou `FAILED`, podendo
passar por `PENDING_REFERENCE` enquanto espera a transação que ela referencia. As transições ficam
numa tabela, e um estado terminal nunca muda: tentar é erro de programação.

As regras de cada tipo ficam num mapa de políticas, e não em `if` espalhados:
- `BET` debita;
- `WIN` credita;
- `LOSS` não mexe no saldo;
- `REFUND` credita e só reverte `BET`;
- `ROLLBACK` faz o inverso da referência e reverte `BET`, `WIN` ou `REFUND`.

O `OPENING` é interno, tem uma factory própria e é recusado se vier de um provedor.

A referência precisa ser do mesmo provedor, jogador, wallet e rodada, ter um tipo permitido, a mesma
moeda e, nas reversões, o mesmo valor. Toda rejeição carrega um código estável, e uma referência só
pode ser revertida uma vez, por qualquer tipo de reversão. Essa é uma interpretação mais estrita
que a do desafio, para impedir que um `REFUND` e um `ROLLBACK` da mesma aposta creditem duas vezes.
Essa regra é garantida por um índice único no banco.

A transação guarda o saldo observado, para o replay devolver o resultado original sem recalcular.
O hash de idempotência sai de um JSON canônico só com os campos de negócio, com as chaves ordenadas.

Detalhes: [docs/architecture/wager-transaction.md](docs/architecture/wager-transaction.md)

## Eventos de integração

Todo evento herda de `IntegrationEvent<T>`, uma base no `core/` com o envelope do desafio:
`eventId`, `eventType`, `version`, `aggregateId`, `correlationId`, `causationId`, `occurredAt` e
`data`. O tipo e a versão ficam na própria subclasse, e um evento só nasce pela factory `from`.

Os quatro eventos são `WalletBalanceChanged` (no contexto da wallet), `WagerTransactionProcessed`,
`WagerTransactionRejected` e `WagerTransactionPendingReference` (no contexto das apostas). O
`data` é JSON estável: dinheiro como string decimal, datas em ISO-8601 e campos opcionais como
`null`.

Cada factory confere a origem: só sai evento de processada de uma transação `PROCESSED`, e o
`WalletBalanceChanged` só sai do lançamento mais recente da wallet. A entrega, que chega com a
outbox, vai ser "pelo menos uma vez", e o consumidor descarta duplicatas pelo `eventId`.

Detalhes: [docs/architecture/integration-events.md](docs/architecture/integration-events.md)

## Configuração

Toda a configuração vem de variáveis de ambiente, listadas no `.env.example`. Um único `.env`
serve para o Docker Compose e para a aplicação.

A configuração é dividida em três partes (aplicação, banco e AWS), para que cada pedaço do
sistema receba só o que precisa. A aplicação valida tudo com o Zod ao iniciar e, se algo estiver
errado, não sobe e mostra todos os problemas de uma vez. Endereços, credenciais e nomes de filas são obrigatórios; só `NODE_ENV`,
`PORT` e `LOG_LEVEL` têm valor padrão.

Detalhes: [docs/architecture/configuration.md](docs/architecture/configuration.md)

## Banco de dados e migrations

O ORM é o **MikroORM** 7, o preferido do desafio, por trazer transações explícitas, lock
pessimista e Unit of Work.

As migrations são escritas em SQL, porque as garantias do desafio precisam estar no banco, com
constraints e triggers. Toda migration é reversível, o arquivo nasce com data e hora no nome (como
no Flyway), e a aplicação não migra sozinha ao subir, para que várias instâncias não tentem migrar
ao mesmo tempo.

Detalhes: [docs/architecture/database-and-migrations.md](docs/architecture/database-and-migrations.md)

## Schema do banco

São cinco tabelas: `wallets`, `wager_transactions`, `wallet_ledger_entries`, `inbox_messages` e
`outbox_messages`. As garantias do desafio estão no schema:
- `UNIQUE` para a wallet por jogador e moeda, a idempotency key, o id externo, o lançamento por
  transação e a versão da wallet;
- `CHECK` para saldo nunca negativo, a conta de cada lançamento, os tipos, os estados e os códigos;
- índice único parcial para a reversão única;
- triggers que deixam o ledger imutável, impedem mudar uma transação terminal e conferem que cada
  lançamento continua o anterior.

As regras que envolvem mais de uma tabela, como "o saldo bate com o último lançamento" e "toda
transação processada que mexe no saldo tem lançamento", são triggers adiadas, que rodam no
`COMMIT`. Juntas, elas garantem que nenhum saldo muda sem lançamento e que nenhum lançamento existe
sem a mudança de saldo.

Cada garantia tem um teste de integração que tenta quebrá-la no Postgres de verdade.

Detalhes: [docs/architecture/database-schema.md](docs/architecture/database-schema.md)

## Health checks e documentação da API

`GET /health/live` diz se o processo está de pé, sem consultar nada externo. `GET /health/ready`
consulta o Postgres e confere se as três filas existem, com dois segundos de limite para cada um, e
responde `503` dizendo qual dependência caiu. Como as duas rotas são abertas, a resposta nunca
mostra a mensagem interna do erro, só um motivo genérico. A regra de "pronto ou não"
fica num caso de uso da camada de aplicação, e cada dependência é uma implementação de uma porta.

A especificação OpenAPI é gerada a partir do código, com o `@nestjs/swagger`. Ela fica em `/docs`
com a aplicação rodando e versionada em `docs/swagger/openapi.json`. Os testes falham se alguma
rota ficar sem descrição ou se o arquivo versionado ficar desatualizado.

Detalhes: [docs/architecture/health-and-api-documentation.md](docs/architecture/health-and-api-documentation.md)

## Testes

Três grupos: unidade, integração e end-to-end. Nada de banco ou fila é substituído por mock; os
testes de integração e end-to-end usam o Postgres e o MiniStack de verdade. Os testes rodam num
banco separado, o `wagering_test`, para nunca mexer nos dados de desenvolvimento. Cada garantia do
schema tem um teste que tenta quebrá-la, dentro de uma transação desfeita no final.

Detalhes: [docs/architecture/testing.md](docs/architecture/testing.md)
