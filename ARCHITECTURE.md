# ARCHITECTURE

> Documento vivo das decisões técnicas do **Distributed Wagering Processor**.
> Cada seção registra **o que foi decidido**, **por quê** e **o que ficou de fora**.

## Sumário

1. [Autenticação](#1-autenticação)
   - [1.1 Decisão: não implementar agora](#11-decisão-não-implementar-agora)
   - [1.2 O desenho que eu adotaria](#12-o-desenho-que-eu-adotaria)
   - [1.3 Autenticar não é autorizar](#13-autenticar-não-é-autorizar)
   - [1.4 Canal SQS](#14-canal-sqs)
   - [1.5 Ponto de extensão no código](#15-ponto-de-extensão-no-código)
   - [1.6 Alternativas descartadas](#16-alternativas-descartadas)
2. [Ambiente local](#2-ambiente-local)
   - [2.1 Emulador de SQS: MiniStack](#21-emulador-de-sqs-ministack)
   - [2.2 Como o Docker Compose está organizado](#22-como-o-docker-compose-está-organizado)
   - [2.3 Filas](#23-filas)
   - [2.4 Versões e portas](#24-versões-e-portas)
   - [2.5 Limitações](#25-limitações)
3. [Estrutura do código](#3-estrutura-do-código)
4. [Configuração](#4-configuração)
5. [Banco de dados e migrations](#5-banco-de-dados-e-migrations)
6. [Testes](#6-testes)

---

## 1. Autenticação

### 1.1 Decisão: não implementar agora

**A autenticação não está implementada neste desafio. A decisão foi intencional.**

O desafio deixa claro que autenticação não vale pontos e não deve competir com correção
financeira, concorrência e idempotência. Subir e configurar um Identity Provider (realm,
clients, mappers, testes com token) consome um tempo que rende mais nas garantias do ledger.

Isso não significa ignorar o tema. Esta seção descreve o desenho que eu adotaria, o ponto
de extensão deixado no código e as regras de domínio que valem **com ou sem** autenticação.

> **Resumo:** cada provedor seria um *client* OAuth2 no Keycloak, autenticado por
> *Client Credentials*. A API validaria o JWT localmente via JWKS e garantiria que o
> provedor do token é o mesmo provedor da operação.

---

### 1.2 O desenho que eu adotaria

Quem chama a API são **sistemas**: provedores de jogos, o backoffice da plataforma e o
time de operações. Não existe usuário final digitando senha. Para comunicação
máquina-para-máquina, o fluxo padrão é o **OAuth2 Client Credentials**.

**IdP: Keycloak.** É o mais comum no mercado, tem OIDC completo e sobe facilmente no
Docker Compose.

- **Um client por provedor** (`provider-a`, `provider-b`, ...), do tipo *confidential*.
  Cada provedor recebe seu `client_id` e `client_secret`.
- **Claim `provider_id`** injetada no token pelo Keycloak. A identidade do provedor vem do
  IdP, nunca do que o chamador declara.
- **Audience** `wagering-api`, para que um token emitido para outro serviço não seja aceito.
- **Scopes por responsabilidade:** `wagering:write` e `wagering:read` para provedores,
  `wallets:write` e `wallets:read` para o backoffice e `reconciliation:run` para operações.

```mermaid
sequenceDiagram
    autonumber
    participant P as provider-a
    participant KC as Keycloak
    participant API as Wagering API
    participant UC as Use case

    Note over P,KC: Token reutilizado até expirar (~5 min)
    P->>KC: grant_type=client_credentials<br/>client_id + client_secret
    KC-->>P: access_token (JWT com provider_id)

    P->>API: POST /wagering/transactions<br/>Authorization: Bearer JWT
    API->>API: Valida assinatura (JWKS em cache),<br/>iss, aud, exp e scope
    alt token ausente, inválido ou expirado
        API-->>P: 401 Unauthorized
    else scope insuficiente
        API-->>P: 403 Forbidden
    else token ok
        API->>UC: execute(command, identity)
        alt provider do token diferente do provider da operação
            UC-->>API: ProviderMismatch
            API-->>P: 403 Forbidden
        else mesmo provider
            UC-->>API: resultado
            API-->>P: resposta normal da API
        end
    end
```

Dois detalhes que sustentam o desenho:

1. **A API não chama o Keycloak a cada requisição.** A chave pública vem do endpoint JWKS e
   fica em cache. Se o Keycloak cair, os tokens já emitidos continuam válidos, e o caminho
   financeiro não ganha mais uma dependência síncrona.
2. **O token tem vida curta** (cerca de 5 minutos). Para cortar um provedor, basta desabilitar
   o client no Keycloak, sem precisar de lista de revogação.

---

### 1.3 Autenticar não é autorizar

**O token diz quem você é; o domínio decide o que você pode fazer.**

Um JWT válido do `provider-a` não pode agir em nome do `provider-b`. A identidade do token
é vinculada a **todo lugar onde um provedor aparece na requisição**:

| Onde | Regra |
|---|---|
| Body de `POST /wagering/transactions` | `providerId` do payload igual ao `provider_id` do token |
| Path de `GET /providers/:providerId/...` | `:providerId` igual ao `provider_id` do token |
| `GET /wagering/transactions/:id` | a transação encontrada precisa pertencer ao provedor do token. Se não pertencer, a resposta é `404`, para não revelar que o id existe |
| `Idempotency-Key` | a unicidade é por `(providerId, idempotencyKey)` no banco, então um provedor não consegue "ocupar" a chave de outro |

O mapeamento HTTP desta camada segue o padrão do resto da API:

| Situação | HTTP | Código | Pode reenviar? |
|---|---|---|---|
| Token ausente, inválido ou expirado | `401` | `AUTH_UNAUTHENTICATED` | Sim, com um token novo |
| Scope insuficiente | `403` | `AUTH_FORBIDDEN` | Não, é configuração |
| Provedor do token ≠ provedor da operação | `403` | `AUTH_PROVIDER_MISMATCH` | Não, o payload está errado |

---

### 1.4 Canal SQS

Conforme o escopo do desafio, as mensagens da fila são **canal interno confiável**: não
carregam token e não passam pelo guard HTTP. Em produção, essa confiança viria da
infraestrutura, com uma política IAM que só permite `sqs:SendMessage` a serviços internos.

O que **não** muda: o `providerId` da mensagem passa pelas **mesmas validações de domínio**
da entrada HTTP, porque as duas entradas chamam o **mesmo use case**.

```mermaid
flowchart LR
    subgraph HTTP["Entrada HTTP"]
        H1["Controller"] --> H2["AuthGuard<br/>(token + scope)"]
    end

    subgraph FILA["Entrada SQS"]
        Q1["SQS Consumer"] --> Q2["Inbox<br/>(dedup por messageId)"]
    end

    H2 --> UC
    Q2 --> UC

    subgraph DOMINIO["Mesmo use case, mesmas regras"]
        UC["SubmitWagerTransaction"] --> R1["vínculo com a identidade<br/>(quando houver token)"]
        R1 --> R2["wallet pertence ao player"]
        R2 --> R3["moeda da wallet == moeda da operação"]
        R3 --> R4["referência do mesmo provider,<br/>player, wallet e rodada"]
    end
```

A fila pula a **autenticação**, mas não pula a **regra de negócio**.

---

### 1.5 Ponto de extensão no código

A autenticação precisa poder entrar depois **sem mexer em controllers nem em use cases**. Para
isso, o código expõe uma porta explícita, no estilo *ports & adapters*:

```mermaid
classDiagram
    direction LR

    class ProviderIdentityPort {
        <<interface>>
        +authenticate(request) Promise~CallerIdentity~
    }

    class CallerIdentity {
        +subject: string
        +providerId?: string
        +scopes: ReadonlySet~string~
    }

    class NoopProviderIdentityAdapter
    class KeycloakJwtIdentityAdapter

    class AuthGuard {
        +canActivate(ctx) boolean
    }

    ProviderIdentityPort <|.. NoopProviderIdentityAdapter : atual
    ProviderIdentityPort <|.. KeycloakJwtIdentityAdapter : futuro
    AuthGuard --> ProviderIdentityPort
    ProviderIdentityPort ..> CallerIdentity
```

| Peça | Papel |
|---|---|
| `ProviderIdentityPort` | Contrato: dada a requisição, devolve quem está chamando |
| `NoopProviderIdentityAdapter` | **Implementação atual** (`AUTH_MODE=disabled`). Devolve uma identidade confiável, sem `providerId` vinculado e com todos os scopes |
| `KeycloakJwtIdentityAdapter` | **Implementação futura.** Valida o JWT via JWKS e extrai `provider_id` e `scope` |
| `AuthGuard` | Guard global do NestJS. Chama a porta, confere o scope da rota e anexa a identidade à requisição |
| `@Public()` | Libera as rotas abertas (`/health/live` e `/health/ready`) |

O vínculo da identidade com o provedor fica no **use case**, não no guard:

- com o adapter no-op, `providerId` vem `undefined` e o vínculo não é exigido;
- com o adapter Keycloak, o vínculo passa a valer sozinho, sem mudar o use case.

Para ligar a autenticação de verdade, basta subir o Keycloak no Compose, implementar o
`KeycloakJwtIdentityAdapter` e trocar para `AUTH_MODE=keycloak`. Nada disso toca em wallet,
ledger, outbox ou concorrência.

> **Proteção do modo no-op:** a aplicação loga um `WARN` na inicialização com
> `AUTH_MODE=disabled` e **se recusa a subir** com essa configuração quando
> `NODE_ENV=production`.

---

### 1.6 Alternativas descartadas

- **Tabela própria de usuários com hash de senha:** proibido pelo desafio, e reinventa um IdP
  com mais risco.
- **API key estática por provedor:** sem expiração nem scopes padronizados, com rotação manual
  e segredos guardados no banco da aplicação.
- **Zitadel:** também atenderia. O Keycloak ganhou por ser o mais conhecido no mercado.
- **Introspection a cada requisição:** adiciona latência e uma dependência síncrona no caminho
  financeiro. A validação local via JWKS, com token de vida curta, resolve o mesmo problema.

---

## 2. Ambiente local

### 2.1 Emulador de SQS: MiniStack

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

### 2.2 Como o Docker Compose está organizado

O `docker-compose.yml` fica na raiz, então basta rodar `docker compose up`. Arquivos de apoio
ficam em `docker/`, separados por serviço. Eles não ficam em `infrastructure/` porque essa pasta
guarda código da aplicação (seção 3), e não arquivos de container.

São três serviços:

- **postgres:** o banco.
- **ministack:** o emulador de SQS.
- **queue-setup:** um container rápido que espera o MiniStack ficar pronto, cria as filas com a
  AWS CLI e termina. Usei a AWS CLI em vez de algum recurso próprio do MiniStack para que o
  mesmo script sirva em qualquer emulador. Ele pode rodar quantas vezes for preciso sem dar erro.

Alguns cuidados:

- Todas as variáveis têm valor padrão, então o projeto sobe sem precisar criar `.env`.
- Os serviços têm healthcheck, para que ninguém dependa de um serviço que ainda não está pronto.
- Tudo roda em UTC. Em sistema financeiro, as datas ficam em UTC, e quem exibe converte para o
  fuso local.

### 2.3 Filas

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

### 2.4 Versões e portas

As imagens têm versão fixa, para que o ambiente seja sempre o mesmo.

| Serviço | Imagem | Porta |
|---|---|---|
| PostgreSQL | `postgres:18.6-alpine` | `5432` |
| MiniStack | `ministackorg/ministack:1.5.40` | `4566` |
| AWS CLI | `amazon/aws-cli:2.42.1` | nenhuma |

As portas são as padrão. Se alguma estiver ocupada, dá para trocar com `POSTGRES_PORT` ou
`MINISTACK_PORT`.

### 2.5 Limitações

- **O MiniStack guarda as filas em memória.** Se ele reiniciar sozinho, as filas somem, e basta
  rodar `docker compose up -d` de novo. Não há perda de dados importantes, porque quem guarda a
  verdade é o Postgres.
- **As senhas locais são fixas** (`test`/`test` e `wagering`/`wagering`). Servem só para
  desenvolvimento.

---

## 3. Estrutura do código

O projeto segue a arquitetura hexagonal (ports and adapters), organizada nas quatro camadas
clássicas do DDD. A ideia é deixar as regras de negócio no centro, sem saber nada de banco, fila
ou framework, e colocar os detalhes técnicos nas bordas.

```
src/
  domain/           regras de negócio puras: Money, Wallet, WagerTransaction, ledger
  application/      casos de uso e as portas (interfaces) que eles precisam
  presentation/     entrada HTTP: controllers e DTOs
  root.module.ts    módulo raiz do NestJS, que junta tudo
  main.ts           sobe a aplicação
infrastructure/
  configuration/    leitura e validação das variáveis de ambiente
  database/         MikroORM, migrations e repositórios
  messaging/        SQS: consumidor, publicação e outbox
tests/
  integration/      testes com Postgres e MiniStack de verdade
  end-to-end/       a aplicação inteira subindo
  support/          utilitários compartilhados pelos testes
docker/             arquivos de apoio dos containers
```

A regra que vale é a das dependências: o domínio não importa nada de fora, os casos de uso
dependem só do domínio e das portas, e a infraestrutura implementa essas portas.

**A infraestrutura fica fora de `src/`, na raiz do projeto.** Foi uma decisão do time. Em `src/`
fica o que é a aplicação em si: regras, casos de uso e a entrada HTTP. Em `infrastructure/`
fica tudo o que fala com o mundo de fora, como banco, filas e configuração. Com as pastas
separadas fisicamente, fica fácil ver se o código de dentro está importando algo de fora, o que
não pode acontecer.

O custo é pequeno: o build compila as duas pastas (`tsconfig.build.json`) e os imports de
`src/` para a infraestrutura saem da pasta (`../infrastructure/...`). Esse é o único sentido
permitido, e só o módulo raiz e o `main.ts` fazem isso, para montar a aplicação.

As pastas vão aparecendo conforme o código delas é escrito.

Algumas escolhas de nome:

- **`presentation/`, e não `interface/`.** É o nome clássico dessa camada no DDD e não confunde
  com `interface` do TypeScript.
- **`database/`** para tudo que é banco: configuração do MikroORM, migrations e, depois, os
  repositórios. O módulo do NestJS correspondente é o `DatabaseModule`.
- **`RootModule`, e não `ApplicationModule`.** Assim o módulo raiz não se confunde com a pasta
  `application/`, que é a camada dos casos de uso.
- **`tests/`** guarda os testes que precisam de containers. Os testes de unidade ficam ao lado do
  código que testam (`*.spec.ts`).

---

## 4. Configuração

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
  mal se ficarem com o valor comum.
- Endereços, credenciais e nomes de filas são obrigatórios. Um padrão escondido aqui poderia
  fazer a aplicação conectar no banco errado sem ninguém perceber.
- `AWS_ENDPOINT_URL` é opcional. Localmente aponta para o MiniStack; sem ele, o SDK usa a AWS
  de verdade.
- `AUTH_MODE` por enquanto só aceita `disabled`, já que a autenticação não foi implementada
  (seção 1).
- `AWS_REGION` fica como `us-east-1`. No MiniStack a região não muda nada, e essa é a região
  padrão dos emuladores, que aparece nos ARNs das filas. Em produção, para um cassino no Brasil,
  o natural seria `sa-east-1` (São Paulo), e basta trocar a variável.

O código da configuração fica em `infrastructure/configuration/`. O resto da aplicação
recebe um objeto `ApplicationConfiguration` já validado e tipado, e não lê `process.env`
diretamente.

---

## 5. Banco de dados e migrations

### ORM: MikroORM

O desafio aceita MikroORM ou TypeORM e prefere o MikroORM. Fiquei com ele, na versão 7. Ele traz
de fábrica o que o projeto mais precisa: transações explícitas, lock pessimista
(`SELECT ... FOR UPDATE`) e o padrão Unit of Work, que junta todas as alterações e grava tudo de
uma vez no commit.

Antes de seguir, testei se ele funciona bem com Bun, NestJS 12 e ESM. Funcionou, com dois
detalhes:

- Na versão 7, o MikroORM só abre a conexão quando precisa e não cria o banco sozinho. Por isso,
  quem garante que o banco existe é o comando de migrations (localmente) e o preparo dos testes.
- O CLI, quando roda pelo Bun, não carrega o `.env` sozinho. Os scripts passam o arquivo
  explicitamente com `--env-file=.env`. Se o arquivo não existir, o Bun segue normalmente e usa
  as variáveis do ambiente.

### Migrations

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
- **A aplicação não roda migrations ao subir.** Com três ou mais instâncias subindo juntas, todas
  tentariam migrar ao mesmo tempo. Migrar é um passo separado, feito antes de subir a aplicação.

A primeira migration só define o fuso do banco como UTC. Ela existe para provar que o fluxo
inteiro funciona antes de criar as tabelas de verdade.

---

## 6. Testes

São três grupos:

| Comando | O que testa | Precisa do Docker? |
|---|---|---|
| `bun run test` | Testes de unidade, ao lado do código em `src/` e `infrastructure/` | Não |
| `bun run test:integration` | Banco e filas de verdade: migrations, comando de migrations, filas e DLQ | Sim |
| `bun run test:end-to-end` | A aplicação inteira subindo, inclusive como processo separado | Sim |

Nada de banco ou fila é substituído por mock. Os testes de integração e end-to-end conversam com
o Postgres e o MiniStack do `docker-compose.yml`, como o desafio exige.

Os testes usam um banco separado, o `wagering_test`, criado automaticamente. Assim, rodar os
testes nunca mexe nos dados do banco de desenvolvimento.

As filas, por outro lado, são as mesmas do ambiente local. Cada teste usa mensagens com
identificadores únicos e apaga o que criou.
