# Estrutura do código

O projeto segue a arquitetura hexagonal (ports and adapters), com as camadas do DDD dentro de cada
contexto de negócio. As regras de negócio ficam no centro, sem saber nada de banco, fila ou
framework, e os detalhes técnicos ficam nas bordas.

```
src/
  modules/
    wagering/
      domain/
        entities/
        value-objects/
        services/
        events/
        errors/
      application/
        use-cases/
        services/
        ports/
        errors/
      adapters/
        inbound/
          http/
            dto/
            mappers/
          messaging/
      wagering.module.ts
      wager-submission.providers.ts
    wallet/
      domain/
      application/
      adapters/
      wallet.module.ts
    operations/
      application/
      adapters/
      operations.module.ts
  shared/
    domain/
    application/
    adapters/
    errors/
  integration/
    contracts/
    domain/
    application/
  composition/
    root.module.ts
    worker.module.ts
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
  scenarios/
  load/
  support/
```

## O que fica em cada pasta

| Pasta | O que tem |
|---|---|
| `modules/wagering/` | As transações de aposta: a `WagerTransaction`, as regras de cada tipo e de referência, os eventos, a submissão, o worker de pendentes, as rotas de transação e de abertura da wallet e o consumidor da fila |
| `modules/wallet/` | A `Wallet`, o ledger, a versão, a reconciliação e as rotas de consulta da wallet |
| `modules/operations/` | Health checks e `/metrics`, usados pela API e pelo worker |
| `shared/` | O que todos os contextos usam: o `Money`, os erros base, o relógio, o gerador de ids, a telemetria, a autenticação e as peças comuns da API, como o filtro de erros, a validação e o Swagger |
| `integration/` | A conversa com outros sistemas: o envelope dos eventos (`contracts/`), a `OutboxMessage` e a `InboxMessage`, as portas da outbox e da inbox e o caso de uso que publica a outbox |
| `composition/` | Os módulos raiz da API e do worker, que juntam os contextos com a infraestrutura |
| `infrastructure/` | Os adapters de saída: banco, filas, configuração, logs e métricas |

Dentro de um contexto:

| Pasta | O que tem |
|---|---|
| `domain/entities/` | Objetos com identidade e ciclo de vida: `WagerTransaction`, `Wallet`, `WalletLedgerEntry` |
| `domain/value-objects/` | Valores sem identidade: o tipo e o estado da transação, os códigos de falha, a versão da wallet, a direção do lançamento, o resultado da reconciliação |
| `domain/services/` | Regras que não cabem numa entidade só: o que cada tipo pode fazer, a avaliação da referência e o limite de tentativas das pendentes |
| `domain/events/` e `domain/errors/` | Os eventos de integração e os erros do contexto |
| `application/use-cases/` | Uma pasta por caso de uso, com o caso de uso e o que só ele usa |
| `application/services/` | O `WagerTransactionProcessor`, a regra de aplicar uma transação, usada pela submissão e pelo worker de pendentes |
| `application/ports/` | Os contratos que a infraestrutura implementa |
| `adapters/inbound/http/` | Os controllers, os DTOs de pedido e de resposta (`dto/`) e a conversão do domínio para a resposta (`mappers/`) |
| `adapters/inbound/messaging/` | O consumidor da fila e o formato da mensagem |
| `<contexto>.module.ts` | O módulo do NestJS do contexto: os controllers e a montagem dos casos de uso |

## A regra das dependências

- O domínio não importa nada de fora. Os casos de uso dependem só do domínio e das portas, e a
  infraestrutura implementa as portas.
- `shared/` não conhece nenhum contexto. `integration/` usa só o `shared/`.
- `wagering/` pode usar `wallet/`, porque uma aposta mexe na carteira. O contrário nunca.
- Só a `composition/` e os pontos de entrada (`main.ts`, `worker.ts` e `export-openapi.ts`)
  importam da infraestrutura, para montar a aplicação.

Os módulos do NestJS da infraestrutura que entregam portas (`DatabaseModule`, `SystemModule`,
`HealthModule` e `AuthenticationModule`) são globais. Assim, o módulo de cada contexto declara só os
controllers e os casos de uso, pedindo as portas pelo token, e nunca importa a infraestrutura. A
`composition/` importa a infraestrutura uma vez e os módulos dos contextos.

## Decisões

**Os adapters de entrada ficam no contexto, e os de saída em `infrastructure/`.** O controller e o
consumidor da fila são a porta de entrada de um contexto, e mudam junto com ele. O banco, as filas
e as métricas atendem a todos os contextos, e ficam na raiz do projeto. Com a infraestrutura fora de
`src/`, fica fácil ver um import que vai no sentido errado: ele sai da pasta (`../infrastructure/`).

**`shared/`, e não `shared-kernel/` ou `core/`.** O nome diz o que é: o que os contextos
compartilham. Ele fica pequeno de propósito; o que é de um contexto fica no contexto.

**`integration/` separado de `shared/`.** A outbox, a inbox e o envelope dos eventos são a fronteira
com outros sistemas, e não utilitários. Deixá-los juntos mostra num lugar só como o serviço conversa
com o mundo de fora.

**Uma pasta por caso de uso.** Cada caso de uso fica com o que só ele usa. O que mais de um caso de
uso usa fica na raiz de `application/`, como a montagem da transação a partir do pedido
(`wager-transaction-from-command.ts`) e o hash do payload.

**O `WagerTransactionProcessor` fica em `application/services/`, e não em `domain/services/`.** Ele
usa os repositórios, o relógio e o gerador de ids pelas portas, e grava na outbox. Um serviço de
domínio não depende de portas.

**A abertura da wallet fica em `wagering/`.** Ela cria a transação interna `OPENING`, que é do
contexto de apostas. Por isso a rota `POST /wallets` fica em `wagering/adapters/inbound/http/`, e as
consultas da wallet ficam em `wallet/adapters/inbound/http/`.

**`wager-submission.providers.ts` fica em `wagering/`.** A submissão é usada pela API e pelo worker.
O `WageringModule` e o `WorkerModule` montam os casos de uso pela mesma lista, para os dois nunca
divergirem.

**Records, e não entities, na infraestrutura.** As classes que o MikroORM mapeia se chamam
`WalletRecord`, `WagerTransactionRecord` e assim por diante, para não confundir com as entidades do
domínio. A explicação está em [persistência](persistence.md).

**`RootModule`, e não `ApplicationModule`.** Assim o módulo raiz não se confunde com a pasta
`application/`.

## Testes

Em `tests/unit/`, cada teste fica no mesmo caminho do arquivo que testa, sem o `src/` na frente: o
teste de `src/modules/operations/adapters/inbound/http/health.controller.ts` fica em
`tests/unit/modules/operations/adapters/inbound/http/health.controller.spec.ts`. Os outros tipos de
teste ficam em `tests/integration/`, `tests/end-to-end/`, `tests/scenarios/` e `tests/load/`,
explicados em [testes](testing.md).
