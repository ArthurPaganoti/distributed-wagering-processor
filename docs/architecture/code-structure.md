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
  main.ts
  export-openapi.ts
infrastructure/
  authentication/
  configuration/
  database/
  health/
  messaging/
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
  integração, os erros comuns, a porta e o guard da autenticação e a configuração do Swagger.

A regra que vale é a das dependências:

- O domínio não importa nada de fora; os casos de uso dependem só do domínio e das portas; a
  infraestrutura implementa essas portas.
- Os módulos podem usar o `core/`, mas o `core/` não conhece nenhum módulo.
- `wagering/` pode usar `wallet/`, porque uma aposta mexe na carteira. O contrário nunca.

**Mensageria não é um módulo.** Ela é o meio de transporte, não um assunto do negócio. O
consumidor da fila de transações é uma porta de entrada do contexto de apostas, igual ao
controller HTTP, e fica em `modules/wagering/presentation/`. A outbox, o cliente do SQS e a
publicação ficam em `infrastructure/messaging/`.

**A infraestrutura fica fora de `src/`, na raiz do projeto.** Foi uma decisão do time. Em `src/`
fica o que é a aplicação em si: regras, casos de uso e as entradas. Em `infrastructure/`
fica tudo o que fala com o mundo de fora, como banco, filas e configuração. Com as pastas
separadas fisicamente, fica fácil ver se o código de dentro está importando algo de fora, o que
não pode acontecer.

O custo é pequeno: o build compila as duas pastas (`tsconfig.build.json`) e os imports de
`src/` para a infraestrutura saem da pasta (`../infrastructure/...`). Esse é o único sentido
permitido, e só o módulo raiz e os pontos de entrada (`main.ts` e `export-openapi.ts`) fazem
isso, para montar a aplicação.

As pastas vão aparecendo conforme o código delas é escrito. Hoje já existem o `core/` (`Money`, a base
dos eventos de integração, erros de domínio, autenticação e Swagger), o módulo `health/` e o
domínio de `wallet/` (`Wallet`, `WalletLedgerEntry` e o evento `WalletBalanceChanged`) e de
`wagering/` (`WagerTransaction` e os seus três eventos).

Dentro de cada pasta de `infrastructure/`, o arquivo `*.module.ts` fica na raiz da pasta, e o
resto vai para subpastas conforme cresce: os erros em `errors/` e cada parte em uma pasta
própria. Por exemplo, a configuração tem `application/`, `database/` e `aws/`. Isso evita uma
pasta cheia de arquivos soltos.

`infrastructure/configuration/database/` e `infrastructure/database/` são coisas diferentes: a
primeira só lê as variáveis do Postgres; a segunda é o banco em si, com o MikroORM, as migrations
e, depois, os repositórios.

Algumas escolhas de nome:

- **`core/` e `modules/`** vieram de uma sugestão do time: organizar por contexto escala melhor
  que pastas globais por camada, porque tudo de um assunto fica junto.

- **`presentation/`, e não `interface/`.** É o nome clássico dessa camada no DDD e não confunde
  com `interface` do TypeScript.
- **`database/`** para tudo que é banco: configuração do MikroORM, migrations e, depois, os
  repositórios. O módulo do NestJS correspondente é o `DatabaseModule`.
- **`RootModule`, e não `ApplicationModule`.** Assim o módulo raiz não se confunde com a pasta
  `application/`, que é a camada dos casos de uso.
- **`tests/`** guarda todos os testes, separados por tipo. Em `tests/unit/`, cada teste fica no
  mesmo caminho do arquivo que testa, sem o `src/` na frente: o teste de
  `src/modules/health/presentation/http/health.controller.ts` fica em
  `tests/unit/modules/health/presentation/http/health.controller.spec.ts`, e o de
  `infrastructure/configuration/aws/aws-configuration.ts` fica em
  `tests/unit/infrastructure/configuration/aws/aws-configuration.spec.ts`. Assim o código de
  produção fica limpo, só com o que roda de verdade.
