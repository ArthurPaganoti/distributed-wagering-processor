# Setup

Passo a passo para rodar o projeto do zero numa máquina nova.

## O que precisa estar instalado

- [Bun](https://bun.sh) 1.x
- Docker com o Docker Compose

## Passo a passo

Instale as dependências:

```bash
bun install
```

Crie o arquivo de variáveis de ambiente. Os valores do exemplo já funcionam localmente:

```bash
cp .env.example .env
```

Suba o Postgres e o MiniStack. O comando espera os dois ficarem prontos e cria as filas:

```bash
docker compose up -d --wait
```

Aplique as migrations:

```bash
bun run migration:up
```

Suba a aplicação:

```bash
bun run dev
```

A API fica disponível em `http://localhost:3000`, e a documentação das rotas em
`http://localhost:3000/docs`.

Em outro terminal, suba o worker. Ele consome a fila `wager-transactions.fifo`, publica os eventos
da outbox e tenta de novo as referências pendentes:

```bash
bun run dev:worker
```

O worker ouve em `http://localhost:3001` só para `/metrics` e os health checks. A API e o worker
podem ter quantas instâncias forem precisas; cada worker precisa de um `WORKER_PORT` próprio.

## Conferindo se deu certo

| O que conferir | Como |
|---|---|
| Containers de pé | `docker compose ps` mostra `postgres` e `ministack` como `healthy` |
| Filas criadas | `docker compose logs queue-setup` mostra as três filas criadas |
| Aplicação pronta | `curl localhost:3000/health/ready` responde `200` com `postgres` e `sqs` como `up` |
| Worker pronto | `curl localhost:3001/health/ready` responde `200` |
| Métricas | `curl localhost:3000/metrics` e `curl localhost:3001/metrics` respondem no formato do Prometheus |
| Testes passando | `bun run test`, `bun run test:integration`, `bun run test:end-to-end` e `bun run test:scenarios` |

## Problemas comuns

**Porta ocupada.** Se a `5432`, a `4566` ou a `3000` já estiverem em uso, troque `POSTGRES_PORT`,
`MINISTACK_PORT` ou `PORT` no `.env` e suba de novo.

**As filas sumiram.** O MiniStack guarda as filas em memória. Se o container dele reiniciar
sozinho, basta rodar `docker compose up -d --wait` de novo para recriá-las.

**A aplicação não sobe e reclama da configuração.** A mensagem diz exatamente qual variável está
faltando ou com valor errado. Compare o seu `.env` com o `.env.example`.

**Começar do zero.** Para apagar o banco local e recomeçar:

```bash
docker compose down -v
```
