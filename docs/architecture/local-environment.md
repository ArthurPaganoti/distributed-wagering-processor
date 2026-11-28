# Ambiente local

## Emulador de SQS: MiniStack

O desafio deixa usar LocalStack ou MiniStack. Fiquei com o **MiniStack**.

O motivo é simples: desde março de 2026 o LocalStack só sobe com uma conta e um token. Sem
isso, o container nem inicia. Para um projeto que alguém vai clonar e rodar para avaliar, isso
atrapalha. O MiniStack é gratuito, não pede conta e fala a mesma API da AWS, na mesma porta
(`4566`).

Antes de adotar, testei o que o projeto precisa: fila FIFO, deduplicação de mensagens e envio
para a DLQ depois de várias tentativas. Tudo funcionou.

Como a aplicação usa só a API padrão do SQS, dá para trocar para o LocalStack ou para a AWS de
verdade mudando apenas o endpoint.

Também considerei:

- **LocalStack atual:** exige conta e token.
- **LocalStack 4.14.0:** é a última versão sem token, mas está congelada.
- **ElasticMQ:** funciona, mas não é uma das opções que o desafio cita.

## Como o Docker Compose está organizado

O `docker-compose.yml` fica na raiz, então basta rodar `docker compose up`. Arquivos de apoio
ficam em `docker/`, separados por serviço. Eles não ficam em `infrastructure/` porque essa pasta
guarda código da aplicação (veja [estrutura do código](code-structure.md)), e não arquivos de container.

Sem perfil, sobem três serviços:

- **postgres:** o banco.
- **ministack:** o emulador de SQS.
- **queue-setup:** um container rápido que espera o MiniStack ficar pronto, cria as filas com a
  AWS CLI e termina. Usei a AWS CLI em vez de algum recurso próprio do MiniStack para que o
  mesmo script sirva em qualquer emulador. Ele pode rodar quantas vezes for preciso sem dar erro:
  cria a fila que não existe e, na que já existe, aplica os atributos atuais. Assim, mudar
  `SQS_VISIBILITY_TIMEOUT_SECONDS` ou `SQS_MAXIMUM_RECEIVE_COUNT` no `.env` e rodar de novo basta
  para a fila ficar com o valor novo.

Alguns cuidados:

- Todas as variáveis do compose têm valor padrão, então o `docker compose up` funciona mesmo
  sem `.env`. A aplicação, essa sim, precisa do `.env` (veja [configuração](configuration.md)).
- Os serviços têm healthcheck, para que ninguém dependa de um serviço que ainda não está pronto.
- Tudo roda em UTC. Em sistema financeiro, as datas ficam em UTC, e quem exibe converte para o
  fuso local.

## A aplicação no Docker

Com o perfil `application`, o compose também monta a imagem da aplicação e sobe mais três
serviços:

```bash
docker compose --profile application up -d --build --wait
```

| Serviço | O que faz | Espera |
|---|---|---|
| `migrations` | Aplica as migrations e termina | O Postgres ficar pronto |
| `api` | A API, na porta `3000` | As migrations terminarem e as filas serem criadas |
| `worker` | O worker, na porta `3001` | O mesmo que a API |

O `--wait` só volta quando a API e o worker respondem `200` no `/health/ready`, então quem roda o
comando já recebe tudo pronto.

A imagem fica em `docker/application/Dockerfile`. Ela parte do `oven/bun` com versão fixa, instala
as dependências pelo `bun.lock` e roda o TypeScript direto com o Bun, como em desenvolvimento.
O processo roda com o usuário `bun`, e não como root. A API, o worker e as migrations usam a mesma
imagem, mudando só o comando.

Dentro da rede do compose, o `.env` vale para tudo, menos o endereço do Postgres e do MiniStack,
que o compose troca para `postgres` e `ministack`. O `docker compose stop` manda SIGTERM, e a API e
o worker terminam o trabalho em andamento e saem com código zero.

| Alternativa | Por que não usei |
|---|---|
| A API e o worker no compose sem perfil | O `docker compose up` dos testes e do dia a dia subiria a aplicação também, ocupando as portas `3000` e `3001` que o `bun run dev` usa |
| Rodar as migrations ao subir a API | Com várias instâncias, todas tentariam migrar ao mesmo tempo. Um serviço só para isso roda uma vez, antes de qualquer instância |
| Compilar para JavaScript e rodar com Node | O Bun roda o TypeScript direto, que é como o projeto já roda e é testado. Uma imagem diferente do que é testado seria outro risco |

## Filas

| Fila | Para que serve |
|---|---|
| `wager-transactions.fifo` | Recebe as transações dos provedores |
| `wager-transactions-dlq.fifo` | Guarda as mensagens que falharam 5 vezes |
| `wagering-events.fifo` | Recebe os eventos que a aplicação publica |

Cada mensagem tem 30 segundos para ser processada antes de voltar para a fila. Depois de 5
tentativas, ela vai para a DLQ, onde fica guardada por 14 dias para análise. Cinco tentativas
dão margem para falhas passageiras, como o banco reiniciando.

A fila de eventos não está na lista do desafio. Ela existe porque os eventos precisam de um
lugar para ir.

## Versões e portas

As imagens têm versão fixa, para que o ambiente seja sempre o mesmo.

| Serviço | Imagem | Porta |
|---|---|---|
| PostgreSQL | `postgres:18.6-alpine` | `5432` |
| MiniStack | `ministackorg/ministack:1.5.40` | `4566` |
| AWS CLI | `amazon/aws-cli:2.42.1` | nenhuma |
| Aplicação, no perfil `application` | `oven/bun:1.4.5-alpine` | `3000` e `3001` |

As portas são as padrão. Se alguma estiver ocupada, dá para trocar com `POSTGRES_PORT` ou
`MINISTACK_PORT`.

## Limitações

- **O MiniStack guarda as filas em memória.** Se ele reiniciar sozinho, as filas somem, e basta
  rodar `docker compose up -d` de novo. Não há perda de dados importantes, porque quem guarda a
  verdade é o Postgres.
- **A imagem leva as dependências de desenvolvimento.** O CLI do MikroORM, que aplica as
  migrations, é dependência de desenvolvimento. Uma imagem de produção separaria as migrations numa
  imagem própria e deixaria a da aplicação só com o necessário.
- **As senhas locais são fixas** (`test`/`test` e `wagering`/`wagering`). Servem só para
  desenvolvimento.
