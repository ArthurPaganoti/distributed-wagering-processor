# Documentação

Explicação detalhada de cada parte do projeto. O resumo das decisões fica no
[ARCHITECTURE.md](../ARCHITECTURE.md), e o jeito rápido de subir o projeto fica no
[README.md](../README.md).

## Guias

| Documento | Conteúdo |
|---|---|
| [Setup](guides/setup.md) | Como rodar o projeto do zero |
| [Desenvolvimento](guides/development.md) | Comandos, migrations, onde colocar cada coisa, regras de código e commits |

## Arquitetura

| Documento | Conteúdo |
|---|---|
| [Autenticação](architecture/authentication.md) | Por que não foi implementada e o desenho que eu adotaria |
| [Ambiente local](architecture/local-environment.md) | Docker Compose, MiniStack, filas, versões e portas |
| [Estrutura do código](architecture/code-structure.md) | Arquitetura hexagonal, camadas e pastas |
| [Configuração](architecture/configuration.md) | Variáveis de ambiente e validação na inicialização |
| [Banco de dados e migrations](architecture/database-and-migrations.md) | MikroORM e migrations reversíveis |
| [Testes](architecture/testing.md) | Testes de unidade, integração e end-to-end |
