# Testes

São três grupos:

| Comando | O que testa | Precisa do Docker? |
|---|---|---|
| `bun run test` | Testes de unidade, em `tests/unit/` | Não |
| `bun run test:integration` | Banco e filas de verdade: migrations, comando de migrations, cada garantia do schema, repositórios, submissão de transações com concorrência real, filas e DLQ | Sim |
| `bun run test:end-to-end` | A aplicação inteira subindo, inclusive como processo separado | Sim |

Nos testes de integração e end-to-end, nada de banco ou fila é substituído por mock: eles conversam
com o Postgres e o MiniStack do `docker-compose.yml`, como o desafio exige. Só os testes de unidade
dos casos de uso usam repositórios em memória, explicados abaixo.

Todos os testes ficam em `tests/`, um tipo por pasta: `tests/unit/`, `tests/integration/` e
`tests/end-to-end/`. O que eles compartilham fica em `tests/support/`. Os testes de unidade seguem o
mesmo caminho do código que testam, então é fácil achar o teste de qualquer arquivo.

Os testes do schema, em `tests/integration/database/schema/`, tentam quebrar cada garantia do
banco. Eles usam o cliente de Postgres que já vem no Bun, para rodar SQL puro, e cada teste roda
numa transação desfeita no final. Assim, nenhum teste deixa dados para trás nem depende de outro.

Os casos de uso têm testes de unidade com repositórios em memória (`tests/support/in-memory-wagering.ts`),
que imitam o que o banco faz: o claim da chave, o conflito do id externo, a versão esperada da wallet
e o desfazer de tudo quando o trabalho falha. Eles servem para cobrir cada regra e cada erro com
rapidez. Eles não substituem o banco: os mesmos fluxos rodam de novo no Postgres de verdade, em
`tests/integration/wagering/`.

Os testes de concorrência rodam as chamadas ao mesmo tempo com `Promise.all`, cada uma numa conexão
própria do pool, então são transações simultâneas de verdade. Eles terminam conferindo que o saldo
da wallet é igual ao saldo reconstruído pelo ledger. Os testes que gravam de verdade não conseguem
apagar o que gravaram, porque o banco proíbe `DELETE`, então cada teste cria wallets e jogadores
novos, e o banco de testes é recriado pelas migrations no começo.

Os testes usam um banco separado, o `wagering_test`, que eles mesmos criam se não existir. Assim, rodar os
testes nunca mexe nos dados do banco de desenvolvimento.

As filas, por outro lado, são as mesmas do ambiente local. Cada teste usa mensagens com
identificadores únicos e apaga o que criou.
