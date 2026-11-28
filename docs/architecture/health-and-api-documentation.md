# Health checks e documentação da API

## Health checks

São duas rotas, separadas como o desafio pede:

| Rota | Pergunta que responde | O que verifica |
|---|---|---|
| `GET /health/live` | O processo está de pé? | Nada externo. Se responde, está vivo |
| `GET /health/ready` | Dá para receber tráfego? | Uma consulta no Postgres e a existência das três filas no SQS |

A separação importa porque cada uma serve para uma decisão diferente. Se o `live` falha, o
orquestrador reinicia o processo. Se só o `ready` falha, o processo está bem, mas uma dependência
não; aí o certo é parar de mandar tráfego e esperar, não reiniciar.

O `ready` responde `200` quando tudo está de pé e `503` quando algo caiu. O corpo sempre diz qual
dependência está com problema e por quê:

```json
{
  "status": "not_ready",
  "dependencies": [
    { "dependency": "postgres", "status": "up" },
    { "dependency": "sqs", "status": "down", "details": "Unreachable queues: wagering-events.fifo" }
  ]
}
```

O worker tem as mesmas duas rotas, na porta `WORKER_PORT`, com a mesma verificação do Postgres e das
filas.

O motivo é sempre curto e genérico:

| Situação | `details` |
|---|---|
| A verificação lançou um erro, como conexão recusada ou senha errada | `Check failed` |
| A dependência não respondeu a tempo | `No answer within 2000 milliseconds` |
| Alguma fila não existe | `Unreachable queues: ` e o nome das filas |

A mensagem original do erro nunca aparece. A rota é aberta, e uma mensagem como
`password authentication failed for user "wagering"` entregaria a qualquer um o usuário do banco e
o tipo de falha.

## Métricas

`GET /metrics` expõe as métricas da instância no formato texto do Prometheus, com o `prom-client`.
Ela é aberta, como os health checks, porque quem coleta métricas costuma não ter credencial. A API
e o worker expõem cada um as suas; a lista inteira está em
[observabilidade](observability.md#métricas).

Cada verificação tem dois segundos para responder. As duas rodam ao mesmo tempo, então o `ready`
nunca demora mais que isso, mesmo com uma dependência travada. Uma dependência que não responde a
tempo conta como fora do ar.

As duas rotas são abertas, sem autenticação, como o desafio pede. Elas usam o `@Public()` (veja
[autenticação](authentication.md)).

### Como está organizado

Segue a mesma arquitetura do resto do projeto:

| Peça | Onde fica | Papel |
|---|---|---|
| `DependencyHealthCheckPort` | `src/modules/operations/application/ports/` | Contrato de uma verificação: o nome da dependência e o resultado |
| `CheckReadinessUseCase` | `src/modules/operations/application/use-cases/check-readiness/` | Roda todas as verificações juntas, com o limite de tempo, e decide se está pronto |
| `HealthController` | `src/modules/operations/adapters/inbound/http/` | As duas rotas e o status HTTP |
| `DatabaseHealthCheck` | `infrastructure/database/` | Faz um `SELECT 1` no Postgres |
| `QueueHealthCheck` | `infrastructure/messaging/` | Procura cada fila no SQS e lista as que não encontrou |
| `HealthModule` | `infrastructure/health/` | Junta as verificações e entrega para o caso de uso |

Não usei o `@nestjs/terminus`. Ele resolveria, mas colocaria a regra de "pronto ou não" dentro de
uma biblioteca do framework. Com a porta própria, a regra fica na camada de aplicação, é testada
sem o Nest e cada nova dependência é só mais uma implementação da porta.

## Documentação da API (Swagger)

A especificação OpenAPI é gerada a partir do próprio código, com o `@nestjs/swagger`, o pacote
oficial do Nest. Os controllers e as classes de resposta descrevem as rotas, então a documentação
nunca fica desatualizada em relação ao código.

| Onde | O que tem |
|---|---|
| `http://localhost:3000/docs` | A página do Swagger, para ler e testar a API pelo navegador |
| `http://localhost:3000/docs-json` | A especificação em JSON |
| `docs/swagger/openapi.json` | A mesma especificação, versionada no repositório |

O arquivo versionado permite consultar a API sem subir a aplicação. Para gerar de novo depois de
mudar alguma rota:

```bash
bun run openapi:export
```

Estes testes garantem que a documentação continua boa:

- **Toda rota documentada.** Cada rota precisa de resumo, descrição e uma descrição para cada
  status que pode responder. Se alguém criar uma rota sem isso, o teste falha.
- **Arquivo em dia.** O teste compara a especificação gerada com o `docs/swagger/openapi.json`. Se
  alguém mudar a API e esquecer de exportar, o teste falha.

Os schemas dos corpos de entrada saem das mesmas regras do Zod que validam o pedido, pelo
`z.toJSONSchema`. As respostas são descritas por classes com o `@ApiProperty`. As rotas protegidas
usam o `ProtectedRouteDocumentation`, que documenta de uma vez o token, o header `x-correlation-id`
e a resposta `503`. Um terceiro teste confere que o `POST /wagering/transactions` documenta um status
para cada situação.

Os textos da documentação (resumos e descrições) ficam em português. Os nomes de campos e os
valores que a API devolve ficam em inglês, como no resto do código.

A página do Swagger é aberta, como os health checks. Ela não passa pelo guard de autenticação,
porque é servida direto pelo `@nestjs/swagger`, fora dos controllers.
