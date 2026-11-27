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
  configuration/
  database/
  messaging/
tests/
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

Algumas escolhas de nome:

- **`presentation/`, e não `interface/`.** É o nome clássico dessa camada no DDD e não confunde
  com `interface` do TypeScript.
- **`database/`** para tudo que é banco: configuração do MikroORM, migrations e, depois, os
  repositórios. O módulo do NestJS correspondente é o `DatabaseModule`.
- **`RootModule`, e não `ApplicationModule`.** Assim o módulo raiz não se confunde com a pasta
  `application/`, que é a camada dos casos de uso.
- **`tests/`** guarda os testes que precisam de containers. Os testes de unidade ficam ao lado do
  código que testam (`*.spec.ts`).
