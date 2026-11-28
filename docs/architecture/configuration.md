# Configuração

Toda a configuração vem de variáveis de ambiente. O arquivo `.env.example` lista todas elas, já
com valores que funcionam no ambiente local. Para começar, basta copiar:

```bash
cp .env.example .env
```

Um único `.env` serve para o Docker Compose e para a aplicação, porque os dois leem esse
arquivo automaticamente. Assim, a porta do Postgres, por exemplo, é definida num lugar só.

**A aplicação valida tudo ao iniciar.** Se faltar uma variável ou algum valor estiver errado,
ela não sobe e mostra todos os problemas de uma vez:

```
Invalid environment configuration: POSTGRES_PORT: Invalid input: expected number, received NaN
```

É melhor falhar logo na largada do que descobrir o problema depois, com um erro confuso de
conexão no meio de uma transação.

A validação usa o **Zod**. Ele é simples, já entrega os tipos do TypeScript a partir do schema
e mostra mensagens de erro claras.

**O que tem valor padrão e o que não tem:**

- `NODE_ENV`, `PORT` e `LOG_LEVEL` têm padrão (`development`, `3000` e `info`), porque não fazem
  mal se ficarem com o valor comum. O `LOG_LEVEL` é o nível mínimo do log em JSON (veja
  [observabilidade](observability.md#logs-em-json)).
- Endereços, credenciais e nomes de filas são obrigatórios. Um padrão escondido aqui poderia
  fazer a aplicação conectar no banco errado sem ninguém perceber.
- `AWS_ENDPOINT_URL` é opcional. Localmente aponta para o MiniStack; sem ele, o SDK usa a AWS
  de verdade.
- `SQS_MAXIMUM_RECEIVE_COUNT`, `SQS_RETRY_BASE_DELAY_SECONDS` e `SQS_WAIT_TIME_SECONDS` têm
  padrão (`5`, `1` e `20`), explicados em [consumidor da fila](queue-consumer.md#configuração). O
  `SQS_MAXIMUM_RECEIVE_COUNT` também é usado pelo compose na DLQ, então os dois ficam iguais.
- `OUTBOX_BATCH_SIZE`, `OUTBOX_LEASE_SECONDS` e `OUTBOX_POLL_INTERVAL_MILLISECONDS` têm padrão (`100`, `30` e `500`),
  explicados em [publisher da outbox](outbox-publisher.md#configuração).
- `WORKER_PORT` tem padrão `3001`. É a porta em que o worker expõe `/metrics` e os health checks
  (veja [observabilidade](observability.md#o-worker-com-http)).
- As variáveis `PENDING_REFERENCE_*` têm padrão (10 tentativas, de 1 segundo a 5 minutos, lease de
  30 segundos e intervalo de 500 ms), explicados em
  [referências pendentes](pending-references.md#configuração). O maior intervalo não pode ser
  menor que o primeiro.
- `AUTH_MODE` por enquanto só aceita `disabled`, já que a autenticação não foi implementada
  (veja [autenticação](authentication.md)).
- `AWS_REGION` fica como `us-east-1`. No MiniStack a região não muda nada, e essa é a região
  padrão dos emuladores, que aparece nos ARNs das filas. Em produção, para um cassino no Brasil,
  o natural seria `sa-east-1` (São Paulo), e basta trocar a variável.

## Uma configuração por assunto

A configuração é dividida em quatro partes, cada uma com as suas variáveis:

| Classe | Variáveis | Quem usa |
|---|---|---|
| `ApplicationConfiguration` | `NODE_ENV`, `PORT`, `LOG_LEVEL`, `AUTH_MODE` | O `main.ts` e a autenticação |
| `DatabaseConfiguration` | `POSTGRES_*` | O banco e o comando de migrations |
| `AwsConfiguration` | `AWS_*`, os nomes das filas e as variáveis `SQS_*` do consumidor | A mensageria e o worker |
| `WorkerConfiguration` | `WORKER_PORT`, `OUTBOX_*` e `PENDING_REFERENCE_*` | O worker: a porta HTTP das métricas e do health, o publisher da outbox e o worker de pendentes |

As variáveis do publisher ficavam na `AwsConfiguration` quando ele foi criado. Mudei para a
`WorkerConfiguration` quando o worker de pendentes chegou, porque nenhuma das duas é da AWS: o
lease e o intervalo valem para qualquer fila, e o worker de pendentes só fala com o banco.

Assim, cada parte da aplicação recebe só o que precisa. O banco nunca vê as credenciais da AWS,
e o comando de migrations funciona só com as variáveis do Postgres.

Ao subir, a aplicação valida as quatro juntas e junta todos os problemas numa mensagem só, então
quem configura não precisa corrigir um erro de cada vez. Ninguém lê `process.env` fora dessas
classes.

O código fica organizado assim:

```
infrastructure/configuration/
  application/
  database/
  aws/
  worker/
  environment/
  errors/
  configuration.module.ts
```

`environment/` guarda o que as quatro partes compartilham, como a regra de porta válida, de texto
obrigatório e de número inteiro dentro de um intervalo. `errors/` guarda o `InvalidConfigurationError`.
