# Swagger

O arquivo `openapi.json` desta pasta é a especificação OpenAPI da API, gerada a partir do código.

## Como ver

Com a aplicação rodando (`bun run dev`):

| Endereço | Conteúdo |
|---|---|
| `http://localhost:3000/docs` | Página do Swagger, para ler e testar as rotas |
| `http://localhost:3000/docs-json` | A especificação em JSON |

Sem subir a aplicação, dá para abrir o `openapi.json` em qualquer visualizador de OpenAPI, como o
[Swagger Editor](https://editor.swagger.io).

## Como gerar de novo

Depois de criar ou mudar uma rota:

```bash
bun run openapi:export
```

Um teste avisa se o arquivo estiver desatualizado, e outro avisa se alguma rota ficar sem
descrição.

A explicação completa está em
[health checks e documentação da API](../architecture/health-and-api-documentation.md).
