# Documentação

Explicação detalhada de cada parte do projeto. O resumo das decisões fica no
[ARCHITECTURE.md](../ARCHITECTURE.md), e o jeito rápido de subir o projeto fica no
[README.md](../README.md).

## Guias

| Documento | Conteúdo |
|---|---|
| [Setup](guides/setup.md) | Como rodar o projeto do zero |
| [Convenções](guides/conventions.md) | Onde fica cada coisa e as regras que segui no código, nos testes, nas migrations e nos commits |

## Arquitetura

| Documento | Conteúdo |
|---|---|
| [Autenticação](architecture/authentication.md) | Por que não foi implementada e o desenho que eu adotaria |
| [Ambiente local](architecture/local-environment.md) | Docker Compose, MiniStack, filas, versões e portas |
| [Estrutura do código](architecture/code-structure.md) | Arquitetura hexagonal, camadas e pastas |
| [Money](architecture/money.md) | Como o dinheiro é representado, validado e calculado |
| [Wallet e ledger](architecture/wallet-and-ledger.md) | Saldo, versão, lançamentos do ledger e o que é recusado |
| [Transação de aposta](architecture/wager-transaction.md) | Estados, regras por tipo, referências, códigos de falha e hash do payload |
| [Eventos de integração](architecture/integration-events.md) | O envelope, os quatro eventos e como eles ficam estáveis |
| [Configuração](architecture/configuration.md) | Variáveis de ambiente e validação na inicialização |
| [Banco de dados e migrations](architecture/database-and-migrations.md) | MikroORM e migrations reversíveis |
| [Schema do banco](architecture/database-schema.md) | As cinco tabelas e cada garantia no banco: unicidade, imutabilidade e saldo |
| [Persistência](architecture/persistence.md) | Records, mappers, repositórios, mapeamento do `Money` e a unidade de trabalho |
| [Submissão de transação](architecture/wager-submission.md) | O fluxo, a ordem dos locks, a idempotência, as regras e a concorrência |
| [Consumidor da fila](architecture/queue-consumer.md) | O worker, a inbox, o que acontece com cada mensagem, retry, DLQ e SIGTERM |
| [Referências pendentes](architecture/pending-references.md) | O worker que tenta de novo as transações que chegaram antes da referência, o limite e por quê |
| [Publisher da outbox](architecture/outbox-publisher.md) | A reserva com `SKIP LOCKED` e lease, o envio fora da transação, retry, entrega pelo menos uma vez e limitações |
| [Observabilidade](architecture/observability.md) | Os logs em JSON com o contexto da requisição e da mensagem, o que nunca entra no log, cada métrica e o worker com HTTP |
| [Reconciliação](architecture/reconciliation.md) | A conferência do saldo com o ledger, a divergência no log, na métrica e na resposta, e por que uma consulta só |
| [API HTTP](architecture/http-api.md) | As rotas, o status de cada situação, a validação, o cursor do ledger e o correlation id |
| [Health checks e documentação da API](architecture/health-and-api-documentation.md) | `/health/live`, `/health/ready` e o Swagger |
| [Testes](architecture/testing.md) | Testes de unidade, integração e end-to-end |
| [Teste de carga](architecture/load-test.md) | A metodologia, os números desta máquina, o gargalo do MiniStack e o que mudou no publisher |

## API

| Documento | Conteúdo |
|---|---|
| [Swagger](swagger/readme.md) | Como ver e gerar de novo a especificação OpenAPI |
