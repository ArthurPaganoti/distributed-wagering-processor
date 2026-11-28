# Desenvolvimento

Como trabalhar no projeto no dia a dia.

## Comandos

| Comando | O que faz |
|---|---|
| `bun run dev` | Sobe a API e reinicia a cada alteração |
| `bun run start` | Sobe a API |
| `bun run dev:worker` | Sobe o worker da fila e reinicia a cada alteração |
| `bun run start:worker` | Sobe o worker da fila |
| `bun run typecheck` | Confere os tipos do TypeScript |
| `bun run lint` | Roda o lint |
| `bun run format` | Formata o código com o Prettier |
| `bun run test` | Testes de unidade |
| `bun run test:integration` | Testes de integração, com Postgres e MiniStack de verdade |
| `bun run test:end-to-end` | Testes da aplicação inteira subindo |
| `bun run test:scenarios` | Sobe três instâncias da API e três workers e testa todos os cenários |
| `bun run openapi:export` | Gera de novo o `docs/swagger/openapi.json` |
| `bun run migration:create --name=nome_da_migration` | Cria uma migration nova, vazia |
| `bun run migration:up` | Aplica as migrations pendentes |
| `bun run migration:down` | Desfaz a última migration |

Os testes de integração e end-to-end precisam do `docker compose up -d --wait` rodando antes.

## Criando uma migration

Gere o arquivo pelo comando, para que ele já nasça com a data e a hora no nome:

```bash
bun run migration:create --name=add_reconciliation_runs
```

Escreva o SQL no `up` e o caminho de volta no `down`. Toda migration precisa ser reversível, e o
teste de migrations confere isso aplicando tudo, desfazendo tudo e aplicando de novo.

Dois cuidados:

- **Uma migration por vez.** O nome leva a data e a hora com segundos. Duas migrations criadas no
  mesmo segundo ficam em ordem alfabética, e isso pode inverter a ordem certa, por exemplo criando
  uma chave estrangeira antes da tabela que ela referencia. Confira a ordem dos arquivos depois de
  gerar.
- **Migration commitada não se edita.** Qualquer mudança depois do commit vai numa migration nova.

Os detalhes estão em [banco de dados e migrations](../architecture/database-and-migrations.md).

## Onde colocar cada coisa

| O que | Onde |
|---|---|
| Regras de negócio de um contexto | `src/modules/<contexto>/domain/` |
| Casos de uso e portas de um contexto | `src/modules/<contexto>/application/` |
| Controllers, DTOs e consumidores de fila | `src/modules/<contexto>/presentation/` |
| O que é compartilhado entre contextos | `src/core/` |
| Banco, filas, configuração, autenticação | `infrastructure/`, com o `*.module.ts` na raiz de cada pasta e o resto em subpastas, como `errors/` |
| Records, mappers e repositórios | `infrastructure/database/records/`, `mappers/` e `repositories/` |
| Testes de unidade | `tests/unit/`, no mesmo caminho do arquivo testado, sem o `src/` na frente |
| Testes com containers | `tests/integration/` e `tests/end-to-end/` |

O domínio e os casos de uso nunca importam nada de `infrastructure/`, o `core/` não importa
nenhum módulo, e `wallet/` não importa `wagering/`. A explicação completa está
em [estrutura do código](../architecture/code-structure.md).

## Regras de código

- Sem comentários, em nenhum arquivo. O código se explica pelos nomes.
- Nomes em inglês e sem abreviação: `transaction`, e não `tx`; `repository`, e não `repo`.
- Nomes de arquivos sempre em minúsculo.
- Testes cobrindo todos os casos e todos os métodos, inclusive os de erro.
- Toda rota documentada no Swagger: resumo, descrição e uma descrição para cada status que ela
  pode responder, com os textos em português. Os valores que a API devolve (como `ready` ou
  `down`) continuam em inglês, porque fazem parte do contrato. Depois de mudar uma rota, rode
  `bun run openapi:export`.
- Toda decisão técnica nova é documentada em `docs/architecture/` e resumida no
  `ARCHITECTURE.md`.

## Commits

As mensagens seguem o Conventional Commits, com o emoji do Gitmoji na frente:

| Tipo | Quando usar | Exemplo |
|---|---|---|
| `feat` | A aplicação passa a fazer algo novo | `:sparkles: feat: add wallet creation` |
| `test` | Só testes | `:white_check_mark: test: add queue setup tests` |
| `docs` | Só documentação | `:memo: docs: document migrations` |
| `refactor` | Muda a estrutura sem mudar o comportamento | `:truck: refactor: move infrastructure to the root` |
| `chore` | Manutenção que não muda a aplicação | `:whale: chore: add docker compose` |
