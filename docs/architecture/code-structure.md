# Estrutura do código

O projeto segue a arquitetura hexagonal (ports and adapters), organizada nas quatro camadas
clássicas do DDD. A ideia é deixar as regras de negócio no centro, sem saber nada de banco, fila
ou framework, e colocar os detalhes técnicos nas bordas.

```
src/
  core/
    domain/
    application/
    presentation/
    errors/
  modules/
    wallet/
      domain/
      application/
      presentation/
    wagering/
      domain/
      application/
      presentation/
    health/
      application/
      presentation/
  root.module.ts
  worker.module.ts
  wager-submission.providers.ts
  operations.providers.ts
  main.ts
  worker.ts
  export-openapi.ts
infrastructure/
  authentication/
  configuration/
  database/
  health/
  messaging/
  observability/
  scheduling/
  system/
tests/
  unit/
  integration/
  end-to-end/
  support/
docker/
```

O código de `src/` é organizado por assunto de negócio:

- **`modules/`** tem um módulo por contexto: `wallet/` (carteiras e ledger), `wagering/`
  (transações de aposta) e `health/` (health checks). Cada módulo tem as suas camadas: domínio,
  casos de uso e entrada HTTP.
- **`core/`** tem o que é compartilhado por todos os módulos: o `Money`, a base dos eventos de
  integração, a mensagem da outbox e o caso de uso que a publica, os erros comuns, as portas
  compartilhadas (autenticação, relógio, gerador de ids, outbox e publicação de eventos), o guard
  da autenticação e a configuração do Swagger.

A regra que vale é a das dependências:

- O domínio não importa nada de fora; os casos de uso dependem só do domínio e das portas; a
  infraestrutura implementa essas portas.
- Os módulos podem usar o `core/`, mas o `core/` não conhece nenhum módulo.
- `wagering/` pode usar `wallet/`, porque uma aposta mexe na carteira. O contrário nunca.

**Mensageria não é um módulo.** Ela é o meio de transporte, não um assunto do negócio. O
consumidor da fila de transações é uma porta de entrada do contexto de apostas, igual ao
controller HTTP, e fica em `modules/wagering/presentation/`. A outbox, o cliente do SQS e a
publicação ficam em `infrastructure/messaging/`.

**A infraestrutura fica fora de `src/`, na raiz do projeto.** Foi uma decisão minha. Em `src/`
fica o que é a aplicação em si: regras, casos de uso e as entradas. Em `infrastructure/`
fica tudo o que fala com o mundo de fora, como banco, filas e configuração. Com as pastas
separadas fisicamente, fica fácil ver se o código de dentro está importando algo de fora, o que
não pode acontecer.

O custo é pequeno: o build compila as duas pastas (`tsconfig.build.json`) e os imports de
`src/` para a infraestrutura saem da pasta (`../infrastructure/...`). Esse é o único sentido
permitido, e só os módulos raiz (`root.module.ts` e `worker.module.ts`) e os pontos de entrada
(`main.ts`, `worker.ts` e `export-openapi.ts`) fazem isso, para montar a aplicação.

São dois processos saídos do mesmo código: a API (`main.ts` com o `RootModule`) e o worker
(`worker.ts` com o `WorkerModule`). Os casos de uso que os dois usam são montados num lugar só, o
`wager-submission.providers.ts`, para os dois nunca divergirem.

As pastas vão aparecendo conforme o código delas é escrito. Hoje já existem:

- o `core/`, com o `Money`, a base dos eventos de integração, a `OutboxMessage`, os erros de
  domínio e de aplicação, as portas compartilhadas, a autenticação, o Swagger e as peças comuns da
  API: o filtro de erros, a validação, o dinheiro e o correlation id, além da `InboxMessage` e dos
  tipos comuns da fila;
- o módulo `health/`;
- `wallet/`, com o domínio (`Wallet`, `WalletLedgerEntry` e o evento `WalletBalanceChanged`), na
  aplicação as portas do repositório e do leitor, os erros e as consultas, e as rotas de consulta
  da wallet;
- `wagering/`, com o domínio (`WagerTransaction` e os seus três eventos), na aplicação as portas, o
  `WagerTransactionProcessor` e os casos de uso de submissão, de registro de falha, de abertura da
  wallet e de consulta, e as entradas: as rotas de transação e de abertura da wallet e o consumidor
  da fila, em `presentation/queue/`.

A abertura da wallet fica em `wagering/`, e não em `wallet/`, porque ela cria a transação interna
`OPENING`, que é do contexto de apostas. Pelo mesmo motivo, a rota `POST /wallets` fica em
`wagering/presentation/http/`, enquanto as consultas da wallet ficam em `wallet/presentation/http/`.

Dentro de cada pasta de `infrastructure/`, o arquivo `*.module.ts` fica na raiz da pasta, e o
resto vai para subpastas conforme cresce: os erros em `errors/` e cada parte em uma pasta
própria. Por exemplo, a configuração tem `application/`, `database/` e `aws/`. Isso evita uma
pasta cheia de arquivos soltos.

`infrastructure/configuration/database/` e `infrastructure/database/` são coisas diferentes: a
primeira só lê as variáveis do Postgres; a segunda é o banco em si, com o MikroORM, as migrations,
os records, os mappers, os repositórios, os leitores e a unidade de trabalho. `infrastructure/system/` tem o
relógio, o gerador de ids e o loop dos workers. `infrastructure/observability/` tem o logger em JSON, o
contexto dos logs e as métricas, com o `prom-client`, e `infrastructure/scheduling/` tem o loop do
worker de pendentes. Os health checks e o `/metrics` são montados por `src/operations.providers.ts`,
usado pela API e pelo worker.

Algumas escolhas de nome:

- **`core/` e `modules/`**, porque organizar por contexto escala melhor que pastas globais por
  camada: tudo de um assunto fica junto.

- **`presentation/`, e não `interface/`.** É o nome clássico dessa camada no DDD e não confunde
  com `interface` do TypeScript.
- **`database/`** para tudo que é banco: configuração do MikroORM, migrations e repositórios. O
  módulo do NestJS correspondente é o `DatabaseModule`.
- **Uma função só para o que se repete.** O que mais de um lugar precisa fica numa função
  compartilhada: `errorCodeOf`, `copyDate`, `canonicalJsonOf`, `sha256Of`,
  `exponentialBackoffDelay`, `assertActsForOwnProvider` e as funções da inbox (`receiveDelivery` e
  `completeDelivery`) no `core/`, e `isUniqueViolationOf` e `readOnlyQuery` na infraestrutura.
- **Records, e não entities.** As classes que o MikroORM mapeia se chamam `WalletRecord`,
  `WagerTransactionRecord` e assim por diante, para não confundir com as entidades do domínio. A
  explicação está em [persistência](persistence.md).
- **`RootModule`, e não `ApplicationModule`.** Assim o módulo raiz não se confunde com a pasta
  `application/`, que é a camada dos casos de uso.
- **`tests/`** guarda todos os testes, separados por tipo. Em `tests/unit/`, cada teste fica no
  mesmo caminho do arquivo que testa, sem o `src/` na frente: o teste de
  `src/modules/health/presentation/http/health.controller.ts` fica em
  `tests/unit/modules/health/presentation/http/health.controller.spec.ts`, e o de
  `infrastructure/configuration/aws/aws-configuration.ts` fica em
  `tests/unit/infrastructure/configuration/aws/aws-configuration.spec.ts`. Assim o código de
  produção fica limpo, só com o que roda de verdade.
