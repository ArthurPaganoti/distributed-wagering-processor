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
  mal se ficarem com o valor comum.
- Endereços, credenciais e nomes de filas são obrigatórios. Um padrão escondido aqui poderia
  fazer a aplicação conectar no banco errado sem ninguém perceber.
- `AWS_ENDPOINT_URL` é opcional. Localmente aponta para o MiniStack; sem ele, o SDK usa a AWS
  de verdade.
- `AUTH_MODE` por enquanto só aceita `disabled`, já que a autenticação não foi implementada
  (veja [autenticação](authentication.md)).
- `AWS_REGION` fica como `us-east-1`. No MiniStack a região não muda nada, e essa é a região
  padrão dos emuladores, que aparece nos ARNs das filas. Em produção, para um cassino no Brasil,
  o natural seria `sa-east-1` (São Paulo), e basta trocar a variável.

O código da configuração fica em `infrastructure/configuration/`. O resto da aplicação
recebe um objeto `ApplicationConfiguration` já validado e tipado, e não lê `process.env`
diretamente.
