# Testes

São três grupos:

| Comando | O que testa | Precisa do Docker? |
|---|---|---|
| `bun run test` | Testes de unidade, ao lado do código em `src/` e `infrastructure/` | Não |
| `bun run test:integration` | Banco e filas de verdade: migrations, comando de migrations, filas e DLQ | Sim |
| `bun run test:end-to-end` | A aplicação inteira subindo, inclusive como processo separado | Sim |

Nada de banco ou fila é substituído por mock. Os testes de integração e end-to-end conversam com
o Postgres e o MiniStack do `docker-compose.yml`, como o desafio exige.

Os testes de unidade ficam ao lado do código que testam, como `*.spec.ts`. Os outros ficam em
`tests/integration/` e `tests/end-to-end/`, e o que eles compartilham fica em `tests/support/`.

Os testes usam um banco separado, o `wagering_test`, que eles mesmos criam se não existir. Assim, rodar os
testes nunca mexe nos dados do banco de desenvolvimento.

As filas, por outro lado, são as mesmas do ambiente local. Cada teste usa mensagens com
identificadores únicos e apaga o que criou.
