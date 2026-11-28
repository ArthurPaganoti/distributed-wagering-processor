# Testes

São três grupos:

| Comando | O que testa | Precisa do Docker? |
|---|---|---|
| `bun run test` | Testes de unidade, em `tests/unit/` | Não |
| `bun run test:integration` | Banco e filas de verdade: migrations, comando de migrations, cada garantia do schema, filas e DLQ | Sim |
| `bun run test:end-to-end` | A aplicação inteira subindo, inclusive como processo separado | Sim |

Nada de banco ou fila é substituído por mock. Os testes de integração e end-to-end conversam com
o Postgres e o MiniStack do `docker-compose.yml`, como o desafio exige.

Todos os testes ficam em `tests/`, um tipo por pasta: `tests/unit/`, `tests/integration/` e
`tests/end-to-end/`. O que eles compartilham fica em `tests/support/`. Os testes de unidade seguem o
mesmo caminho do código que testam, então é fácil achar o teste de qualquer arquivo.

Os testes do schema, em `tests/integration/database/schema/`, tentam quebrar cada garantia do
banco. Eles usam o cliente de Postgres que já vem no Bun, para rodar SQL puro, e cada teste roda
numa transação desfeita no final. Assim, nenhum teste deixa dados para trás nem depende de outro.

Os testes usam um banco separado, o `wagering_test`, que eles mesmos criam se não existir. Assim, rodar os
testes nunca mexe nos dados do banco de desenvolvimento.

As filas, por outro lado, são as mesmas do ambiente local. Cada teste usa mensagens com
identificadores únicos e apaga o que criou.
