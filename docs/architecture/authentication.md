# Autenticação

## Decisão: não implementar agora

**A autenticação não está implementada neste desafio. A decisão foi intencional.**

O desafio deixa claro que autenticação não vale pontos e não deve competir com correção
financeira, concorrência e idempotência. Subir e configurar um Identity Provider (realm,
clients, mappers, testes com token) consome um tempo que rende mais nas garantias do ledger.

Isso não significa ignorar o tema. Este documento descreve o desenho que eu adotaria, o ponto
de extensão deixado no código e as regras de domínio que valem **com ou sem** autenticação.

> **Resumo:** cada provedor seria um *client* OAuth2 no Keycloak, autenticado por
> *Client Credentials*. A API validaria o JWT localmente via JWKS e garantiria que o
> provedor do token é o mesmo provedor da operação.

## O desenho que eu adotaria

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
  `wallets:write` e `wallets:read` para o backoffice e `reconciliation:run` para operações, que é
  o scope da rota de [reconciliação](reconciliation.md).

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

## Autenticar não é autorizar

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

Essas regras de vínculo já estão nos casos de uso. Com o adapter atual, que não informa provedor,
elas não disparam. Quando um adapter de verdade informar o provedor, elas passam a valer sem mudar o
código. Os testes conferem isso trocando o adapter por um que devolve um provedor fixo (veja
[API HTTP](http-api.md#autenticação)).

## Canal SQS

Conforme o escopo do desafio, as mensagens da fila são **canal interno confiável**: não
carregam token e não passam pelo guard HTTP. Em produção, essa confiança viria da
infraestrutura, com uma política IAM que só permite `sqs:SendMessage` a serviços internos.

O que **não** muda: o `providerId` da mensagem passa pelas **mesmas validações de domínio**
da entrada HTTP, porque as duas entradas chamam o **mesmo use case**.

```mermaid
flowchart LR
    subgraph HTTP["Entrada HTTP"]
        H1["Controller"] --> H2["AuthenticationGuard<br/>(token + scope)"]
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

## Ponto de extensão no código

A autenticação precisa poder entrar depois **sem mexer em controllers nem em use cases**. Para
isso, o código tem uma porta explícita, no estilo *ports & adapters*, e um guard que passa por
todas as rotas.

```mermaid
classDiagram
    direction LR

    class ProviderIdentityPort {
        <<abstract>>
        +authenticate(request) Promise~CallerIdentity~
    }

    class CallerIdentity {
        +subject: string
        +providerId?: string
        +scopes: ReadonlySet~AuthorizationScope~
    }

    class DisabledProviderIdentityAdapter
    class KeycloakJwtIdentityAdapter

    class AuthenticationGuard {
        +canActivate(context) boolean
    }

    ProviderIdentityPort <|-- DisabledProviderIdentityAdapter : atual
    ProviderIdentityPort <|-- KeycloakJwtIdentityAdapter : futuro
    AuthenticationGuard --> ProviderIdentityPort
    ProviderIdentityPort ..> CallerIdentity
```

| Peça | Onde fica | Papel |
|---|---|---|
| `ProviderIdentityPort` | `src/shared/application/ports/` | Contrato: dada a requisição, devolve quem está chamando, ou nada se não for possível identificar |
| `DisabledProviderIdentityAdapter` | `infrastructure/authentication/` | **Implementação atual** (`AUTH_MODE=disabled`). Trata toda requisição como chamador confiável, sem `providerId` vinculado e com todos os scopes |
| `KeycloakJwtIdentityAdapter` | ainda não existe | **Implementação futura.** Valida o JWT via JWKS e extrai `provider_id` e `scope` |
| `AuthenticationGuard` | `src/shared/adapters/inbound/http/authentication/` | Guard global do NestJS. Chama a porta, confere os scopes da rota e anexa a identidade à requisição |
| `@Public()` | `src/shared/adapters/inbound/http/authentication/` | Marca rotas abertas, que o guard deixa passar sem pedir identidade |
| `@RequiredScopes()` | `src/shared/adapters/inbound/http/authentication/` | Diz quais scopes uma rota (ou um controller inteiro) exige |

Como o guard se comporta:

| Situação | Resposta |
|---|---|
| Rota com `@Public()` | Passa, sem consultar a porta |
| A porta não identifica o chamador | `401` com o código `AUTH_UNAUTHENTICATED` |
| Falta algum scope exigido pela rota | `403` com o código `AUTH_FORBIDDEN`, listando os scopes que faltam |
| Tudo certo | Passa, com a identidade anexada à requisição |

Com a autenticação desligada, toda requisição passa, porque o adapter atual sempre devolve um
chamador com todos os scopes. Os testes trocam o adapter por versões que recusam o chamador
para provar que o `401` e o `403` funcionam de verdade.

O vínculo da identidade com o provedor fica no **use case**, não no guard:

- com o adapter atual, `providerId` vem `undefined` e o vínculo não é exigido;
- com o adapter Keycloak, o vínculo passa a valer sozinho, sem mudar o use case.

Para ligar a autenticação de verdade, basta subir o Keycloak no Compose, implementar o
`KeycloakJwtIdentityAdapter` e trocar para `AUTH_MODE=keycloak`. Nada disso toca em wallet,
ledger, outbox ou concorrência.

> **Proteção do modo desligado:** a aplicação loga um aviso na inicialização com
> `AUTH_MODE=disabled` e **se recusa a subir** com essa configuração quando
> `NODE_ENV=production`, com o erro `AuthenticationDisabledInProductionError`.

Os nomes evitam abreviações, como o resto do projeto: `AuthenticationGuard` em vez de
`AuthGuard`, e `DisabledProviderIdentityAdapter` em vez de um adapter "no-op".

## Alternativas descartadas

- **Tabela própria de usuários com hash de senha:** proibido pelo desafio, e reinventa um IdP
  com mais risco.
- **API key estática por provedor:** sem expiração nem scopes padronizados, com rotação manual
  e segredos guardados no banco da aplicação.
- **Zitadel:** também atenderia. O Keycloak ganhou por ser o mais conhecido no mercado.
- **Introspection a cada requisição:** adiciona latência e uma dependência síncrona no caminho
  financeiro. A validação local via JWKS, com token de vida curta, resolve o mesmo problema.
