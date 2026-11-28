# Convenções

As convenções que segui no código, nos testes, nas migrations e nos commits. Os comandos estão no
[README](../../README.md), e o porquê de cada decisão técnica está em
[docs/architecture/](../readme.md#arquitetura).

## Onde fica cada coisa

| O quê | Onde |
|---|---|
| Regras de negócio de um contexto | `src/modules/<contexto>/domain/` |
| Casos de uso, portas e erros de aplicação | `src/modules/<contexto>/application/`, com uma pasta por caso de uso |
| Controllers, DTOs, mappers e o consumidor da fila | `src/modules/<contexto>/adapters/inbound/` |
| O que todos os contextos usam | `src/shared/` |
| Eventos, outbox e inbox | `src/integration/` |
| Os módulos raiz da API e do worker | `src/composition/` |
| Banco, filas, configuração, logs e métricas | `infrastructure/` |
| Testes de unidade | `tests/unit/`, no mesmo caminho do arquivo testado, sem o `src/` na frente |

O porquê de cada pasta está em [estrutura do código](../architecture/code-structure.md).

## Código

- Nenhum comentário, em nenhum arquivo. O código se explica pelos nomes.
- Nomes em inglês e sem abreviação: `transaction`, e não `tx`; `repository`, e não `repo`.
- Arquivos em minúsculo.
- Condições e valores com nome: uma constante ou uma variável dizendo o que significam, e nada de
  número mágico.
- O que se repete vira uma função compartilhada, como `errorCodeOf`, `copyDate`,
  `canonicalJsonOf`, `sha256Of` e `exponentialBackoffDelay`.
- Os imports seguem uma ordem: os de efeito colateral, os do `node:`, os pacotes e os relativos.
- Toda rota está documentada no Swagger, em português: resumo, descrição e cada status que ela pode
  responder. Os valores que a API devolve, como `ready` ou `PROCESSED`, ficam em inglês, porque
  fazem parte do contrato.

## Testes

Cada caso tem teste, inclusive os de erro. Os testes de integração e end-to-end usam o Postgres e o
MiniStack de verdade, sem mock de banco ou de fila. Os tipos de teste estão em
[testes](../architecture/testing.md).

## Migrations

Cada migration foi gerada pelo `bun run migration:create`, então leva a data e a hora no nome, e
tem o caminho de volta no `down`. O teste de migrations aplica tudo, desfaz tudo e aplica de novo.
Uma migration commitada nunca foi editada: cada mudança depois dela foi numa migration nova. Os
detalhes estão em [banco de dados e migrations](../architecture/database-and-migrations.md).

## Commits

Os commits seguem o Conventional Commits, com o código do Gitmoji na frente, como
`:sparkles: feat: reconcile a wallet against its ledger`. Cada commit compila e passa em todos os
testes sozinho, e o código e a documentação de cada parte vão em commits separados.
