# Estrutura do código

O projeto segue a arquitetura hexagonal (ports and adapters), organizada nas quatro camadas
clássicas do DDD. A ideia é deixar as regras de negócio no centro, sem saber nada de banco, fila
ou framework, e colocar os detalhes técnicos nas bordas.

```
src/
  domain/
  application/
  presentation/
  root.module.ts
  main.ts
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

A regra que vale é a das dependências: o domínio não importa nada de fora, os casos de uso
dependem só do domínio e das portas, e a infraestrutura implementa essas portas.

**A infraestrutura fica fora de `src/`, na raiz do projeto.** Foi uma decisão do time. Em `src/`
fica o que é a aplicação em si: regras, casos de uso e a entrada HTTP. Em `infrastructure/`
fica tudo o que fala com o mundo de fora, como banco, filas e configuração. Com as pastas
separadas fisicamente, fica fácil ver se o código de dentro está importando algo de fora, o que
não pode acontecer.

O custo é pequeno: o build compila as duas pastas (`tsconfig.build.json`) e os imports de
`src/` para a infraestrutura saem da pasta (`../infrastructure/...`). Esse é o único sentido
permitido, e só o módulo raiz e o `main.ts` fazem isso, para montar a aplicação.

As pastas vão aparecendo conforme o código delas é escrito.

Dentro de cada pasta de `infrastructure/`, o arquivo `*.module.ts` fica na raiz da pasta, e o
resto vai para subpastas conforme cresce: os erros em `errors/` e cada parte em uma pasta
própria. Por exemplo, a configuração tem `application/`, `database/` e `aws/`. Isso evita uma
pasta cheia de arquivos soltos.

`infrastructure/configuration/database/` e `infrastructure/database/` são coisas diferentes: a
primeira só lê as variáveis do Postgres; a segunda é o banco em si, com o MikroORM, as migrations
e, depois, os repositórios.

Algumas escolhas de nome:

- **`presentation/`, e não `interface/`.** É o nome clássico dessa camada no DDD e não confunde
  com `interface` do TypeScript.
- **`database/`** para tudo que é banco: configuração do MikroORM, migrations e, depois, os
  repositórios. O módulo do NestJS correspondente é o `DatabaseModule`.
- **`RootModule`, e não `ApplicationModule`.** Assim o módulo raiz não se confunde com a pasta
  `application/`, que é a camada dos casos de uso.
- **`tests/`** guarda todos os testes, separados por tipo. Em `tests/unit/`, cada teste fica no
  mesmo caminho do arquivo que testa: o teste de
  `infrastructure/configuration/aws/aws-configuration.ts` fica em
  `tests/unit/infrastructure/configuration/aws/aws-configuration.spec.ts`. Assim o código de
  produção fica limpo, só com o que roda de verdade.
