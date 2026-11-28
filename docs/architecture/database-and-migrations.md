# Banco de dados e migrations

## ORM: MikroORM

O desafio aceita MikroORM ou TypeORM e prefere o MikroORM. Fiquei com ele, na versão 7. Ele traz
de fábrica o que o projeto mais precisa: transações explícitas, lock pessimista
(`SELECT ... FOR UPDATE`) e o padrão Unit of Work, que junta todas as alterações e grava tudo de
uma vez no commit.

Na prática, uso dele as transações, o lock e o mapeamento das colunas, mas escrevo com comandos
explícitos, porque as triggers do banco dependem da ordem dos comandos. O porquê está em
[persistência](persistence.md#por-que-escrevo-com-operações-explícitas).

Antes de seguir, testei se ele funciona bem com Bun, NestJS 12 e ESM. Funcionou, com dois
detalhes:

- Na versão 7, o MikroORM só abre a conexão quando precisa e não cria o banco sozinho. O banco de
  desenvolvimento é criado pelo próprio container do Postgres, com o nome de `POSTGRES_DB`. O
  banco de testes é criado pelo preparo dos testes.
- O CLI, quando roda pelo Bun, não carrega o `.env` sozinho. Os scripts passam o arquivo
  explicitamente com `--env-file=.env`. Se o arquivo não existir, o Bun segue normalmente e usa
  as variáveis do ambiente.

## Migrations

As migrations são escritas à mão, em SQL. As garantias do desafio (unicidade, ledger imutável,
saldo nunca negativo) precisam estar no banco, com constraints e triggers, e isso fica mais claro
e controlado em SQL do que gerado automaticamente a partir das entidades. Por isso o snapshot de
schema do MikroORM está desligado.

| Comando | O que faz |
|---|---|
| `bun run migration:create --name=nome_da_migration` | Cria um arquivo novo, vazio |
| `bun run migration:up` | Aplica as migrations pendentes |
| `bun run migration:down` | Desfaz a última migration |

O nome do arquivo leva a data e a hora em que foi criado, por exemplo
`Migration20261127225237_set_database_timezone.ts`. É a mesma ideia do versionamento do Flyway:
a ordem de execução vem do nome, e o arquivo é gerado pelo comando, não escrito na mão.

Algumas regras:

- **Toda migration tem `up` e `down`.** O desafio pede migrations reversíveis, e há um teste que
  aplica tudo, desfaz tudo e aplica de novo.
- **Tudo ou nada.** As migrations pendentes rodam numa única transação. Se uma falhar, nenhuma é
  aplicada.
- **Histórico na tabela `schema_migrations`.**
- **Migration commitada não se edita.** Quem já aplicou a versão antiga não recebe a mudança, e o
  `down` novo pode nem conseguir desfazer o que a versão antiga criou. Qualquer mudança depois do
  commit vai numa migration nova.
- **A aplicação não roda migrations ao subir.** Com três ou mais instâncias subindo juntas, todas
  tentariam migrar ao mesmo tempo. Migrar é um passo separado, feito antes de subir a aplicação.

A primeira migration define o fuso do banco como UTC. As cinco seguintes criam uma tabela cada, na
ordem das chaves estrangeiras: `wallets`, `wager_transactions`, `wallet_ledger_entries`,
`inbox_messages` e `outbox_messages`. Depois, uma acrescenta o código de rejeição
`WALLET_OWNER_MISMATCH` ao `CHECK` dos códigos, outra cria a trigger que impede reescrever um
evento da outbox, outra acrescenta as tentativas do worker de pendentes à `wager_transactions`,
outra acrescenta o código de rejeição `AMOUNT_OUT_OF_RANGE`, e a última cria o índice das pendentes
por provedor e referência. O que cada tabela garante está em
[schema do banco](database-schema.md).
