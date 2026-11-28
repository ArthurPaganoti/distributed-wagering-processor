# ARCHITECTURE

Resumo das decisões técnicas do **Distributed Wagering Processor**. Cada tópico diz o que foi
decidido e por quê, e aponta para o documento com a explicação completa em `docs/`.

## Em resumo

O problema central é mover dinheiro com várias instâncias recebendo pedidos repetidos, fora de ordem
e ao mesmo tempo, sem nunca perder, duplicar ou deixar saldo negativo. Escolhi cada peça para que a
correção dependa do banco, que é a única coisa que todas as instâncias enxergam igual, e não da
memória de um processo ou da boa vontade de quem chama.

| Problema | O que fiz | Por quê | O que descartei |
|---|---|---|---|
| Duas operações na mesma wallet ao mesmo tempo | Lock pessimista por wallet (`SELECT ... FOR UPDATE`) | Quem chega depois espera e é aplicado em ordem, sem erro para o provedor e sem deadlock | Lock otimista por versão, que faria o provedor reenviar a cada conflito; lock distribuído fora do banco, que é mais uma peça para falhar |
| O mesmo pedido chegando de novo | Idempotency key única por provedor, com o hash do payload e o resultado guardados na mesma transação | O replay devolve exatamente a resposta original, e um payload diferente com a mesma chave vira conflito, e não uma segunda operação | Guardar a chave num cache, que pode perder a chave ou divergir do banco |
| A mesma mensagem da fila de novo | Inbox por mensagem, gravada na mesma transação da operação | A entrega é pelo menos uma vez; a inbox torna o efeito exatamente uma vez | Confiar na deduplicação da fila, que tem janela de cinco minutos |
| Saldo e histórico sempre de acordo | Uma transação SQL por operação: saldo, ledger, resultado e eventos no mesmo `COMMIT` | Não existe estado em que um foi gravado e o outro não | Gravar o ledger depois, ou por evento, que abre uma janela de divergência |
| Prova de que o saldo está certo | Ledger imutável, versão da wallet que sobe de um em um, constraints e triggers no banco, e a rota de reconciliação | Um bug no código não consegue quebrar as garantias, e a reconciliação prova de fora que elas valem | Garantias só no código |
| Avisar outros sistemas sem perder evento | Outbox na mesma transação e um publisher com `SKIP LOCKED` e lease | Um evento só existe se a operação existe, e nunca se perde se a fila falhar | Publicar direto na fila depois do `COMMIT`, que perde o evento se o processo cair no meio |
| Operação que chega antes da referência | `PENDING_REFERENCE`, um worker que tenta de novo com backoff e acorda a pendente quando a referência termina, com limite de tentativas | O provedor recebe `202` e não precisa fazer nada, e uma referência que nunca chega vira uma recusa clara | Recusar na hora, que quebraria pedidos legítimos fora de ordem; esperar para sempre |
| Dinheiro | `Money` em centavos inteiros (`bigint`), texto com duas casas na entrada e `numeric(20,2)` no banco | Nenhuma conta perde precisão, e o `number` nunca toca em dinheiro | Ponto flutuante; uma biblioteca decimal para o que só precisa de soma e subtração |

Cada garantia é provada em quatro níveis: testes de unidade de cada regra e erro, testes de
integração no Postgres e no MiniStack de verdade, o script de cenários com três APIs e três workers,
quedas com `kill -9` e o banco parado no meio da carga, e o teste de carga, que termina conferindo
todas as invariantes.

## Autenticação

A autenticação não foi implementada, de propósito. O desafio diz que ela não vale pontos e não
deve competir com correção financeira, concorrência e idempotência.

O desenho que eu adotaria: cada provedor seria um client OAuth2 no Keycloak, autenticado por
Client Credentials. A API validaria o token localmente e garantiria que o provedor do token é o
mesmo provedor da operação.

O ponto de extensão já está no código: a porta `ProviderIdentityPort`, um adapter que hoje trata
todo chamador como confiável e o `AuthenticationGuard`, que passa por todas as rotas e respeita o
`@Public()`. Para ligar a autenticação de verdade, basta trocar o adapter. Com a autenticação
desligada, a aplicação avisa no log e se recusa a subir em produção.

Mensagens da fila são tratadas como canal interno confiável, mas passam pelas mesmas validações
de domínio da entrada HTTP.

Detalhes: [docs/architecture/authentication.md](docs/architecture/authentication.md)

## Ambiente local

O `docker-compose.yml` sobe o Postgres e o MiniStack, e um container rápido cria as três filas:
`wager-transactions.fifo`, `wager-transactions-dlq.fifo` e `wagering-events.fifo`. Com o perfil
`application`, ele também monta a imagem da aplicação, aplica as migrations uma vez e sobe a API e o
worker, e só volta quando os dois respondem prontos. Deixei a aplicação num perfil para o
`docker compose up` do dia a dia e dos testes não ocupar as portas do `bun run dev`.

Usei o **MiniStack** em vez do LocalStack porque, desde março de 2026, o LocalStack só sobe com
conta e token. O MiniStack é gratuito, não pede conta e fala a mesma API da AWS.

As imagens têm versão fixa, as portas são as padrão e tudo roda em UTC. O script das filas pode
rodar de novo a qualquer momento: ele cria o que falta e aplica os atributos do `.env`. A principal limitação é
que o MiniStack guarda as filas em memória.

Detalhes: [docs/architecture/local-environment.md](docs/architecture/local-environment.md)

## Estrutura do código

Arquitetura hexagonal, com as camadas do DDD dentro de cada contexto de negócio. Em `src/modules/`
fica um módulo por contexto (`wagering/`, `wallet/` e `operations/`), cada um com `domain/`,
`application/` e `adapters/inbound/`, onde ficam os controllers e o consumidor da fila. Em
`src/shared/` fica o pouco que todos usam, como o `Money` e a autenticação, e em `src/integration/`
a fronteira com outros sistemas: o envelope dos eventos, a outbox e a inbox. Em
`src/composition/`, os módulos raiz da API e do worker. Em `infrastructure/`, na raiz do projeto,
ficam os adapters de saída: banco, filas, configuração, logs e métricas.

A regra que importa é a das dependências: o domínio não importa nada de fora, `shared/` não
conhece nenhum contexto, `wallet/` não conhece `wagering/`, e só a `composition/` e os pontos de
entrada importam da infraestrutura. Os módulos da infraestrutura que entregam portas são globais,
então o módulo de cada contexto pede as portas pelo token e nunca importa a infraestrutura. A API e
o worker são dois processos saídos do mesmo código.

Detalhes: [docs/architecture/code-structure.md](docs/architecture/code-structure.md)

## Money

Todo valor em dinheiro é um `Money`, e nunca um `number`, que é ponto flutuante e erra centavos.
Por dentro, o valor é um `bigint` em centavos (`"25.00"` vira `2500n`): exato, nativo e sem
biblioteca. Como o sistema só soma e subtrai, não existe arredondamento.

O valor entra e sai como string com duas casas (`{ "amount": "25.00", "currency": "BRL" }`).
Entradas inválidas são rejeitadas, e não corrigidas: NaN, Infinity, notação científica, mais de
duas casas, negativos e moedas fora do padrão ISO-4217. O `Money` é imutável e recusa operações
entre moedas diferentes e resultados acima de 18 dígitos inteiros, o limite do banco.

No banco, valor e moeda ficam em colunas separadas, como o desafio permite: o valor em
`NUMERIC(20,2)`, que é decimal exato, e a moeda em `CHAR(3)`. O MikroORM lê e grava essa coluna como
texto, e na leitura o valor vira `Money` de novo, sem passar por `number` em nenhum momento.

Detalhes: [docs/architecture/money.md](docs/architecture/money.md)

## Wallet e ledger

A `Wallet` guarda o saldo, e o ledger guarda cada movimento que prova esse saldo. O saldo só muda
por `debit` ou `credit`, e os dois sempre devolvem o lançamento correspondente, com o saldo antes
e depois. Assim, saldo e ledger nunca se separam.

A wallet nasce com `version` 1, e a versão sobe a cada movimento. Saldo negativo, outra moeda e
valor zero são recusados, e nada muda quando uma operação é recusada. Com saldo inicial maior que
zero, a abertura já devolve o lançamento `CREDIT` da transação interna `OPENING`.

O lançamento é imutável de verdade: confere a própria conta ao ser criado, não tem nada que possa
mudar e é congelado. Ele guarda a versão da wallet depois do movimento, que no banco tem um
`UNIQUE` para barrar lost update mesmo que o lock falhe.

A wallet só conhece `InsufficientFundsError`. Quem transforma isso em `INSUFFICIENT_FUNDS` (aposta)
ou `REVERSAL_WOULD_OVERDRAW` (reversão) é o processador de apostas, para que `wallet/` não conheça
`wagering/`.

A regra de no máximo uma wallet por jogador e moeda fica no banco, com um `UNIQUE (player_id,
currency)`, porque só ele enxerga todas as wallets, inclusive entre várias instâncias.

Detalhes: [docs/architecture/wallet-and-ledger.md](docs/architecture/wallet-and-ledger.md)

## Transação de aposta

A `WagerTransaction` nasce em `PENDING` e termina em `PROCESSED`, `REJECTED` ou `FAILED`, podendo
passar por `PENDING_REFERENCE` enquanto espera a transação que ela referencia. As transições ficam
numa tabela, e um estado terminal nunca muda: tentar é erro de programação.

As regras de cada tipo ficam num mapa de políticas, e não em `if` espalhados:
- `BET` debita;
- `WIN` credita;
- `LOSS` não mexe no saldo;
- `REFUND` credita e só reverte `BET`;
- `ROLLBACK` faz o inverso da referência e reverte `BET`, `WIN` ou `REFUND`.

O `OPENING` é interno, tem uma factory própria e é recusado se vier de um provedor.

A referência precisa ser do mesmo provedor, jogador, wallet e rodada, ter um tipo permitido, a mesma
moeda e, nas reversões, o mesmo valor. Toda rejeição carrega um código estável, e uma referência só
pode ser revertida uma vez, por qualquer tipo de reversão. Essa é uma interpretação mais estrita
que a do desafio, para impedir que um `REFUND` e um `ROLLBACK` da mesma aposta creditem duas vezes.
Essa regra é garantida por um índice único no banco.

A transação guarda o saldo observado, para o replay devolver o resultado original sem recalcular.
O hash de idempotência sai de um JSON canônico só com os campos de negócio, com as chaves ordenadas.

Detalhes: [docs/architecture/wager-transaction.md](docs/architecture/wager-transaction.md)

## Eventos de integração

Todo evento herda de `IntegrationEvent<T>`, uma base em `integration/contracts/` com o envelope do desafio:
`eventId`, `eventType`, `version`, `aggregateId`, `correlationId`, `causationId`, `occurredAt` e
`data`. O tipo e a versão ficam na própria subclasse, e um evento só nasce pela factory `from`.

Os quatro eventos são `WalletBalanceChanged` (no contexto da wallet), `WagerTransactionProcessed`,
`WagerTransactionRejected` e `WagerTransactionPendingReference` (no contexto das apostas). O
`data` é JSON estável: dinheiro como string decimal, datas em ISO-8601 e campos opcionais como
`null`.

Cada factory confere a origem: só sai evento de processada de uma transação `PROCESSED`, e o
`WalletBalanceChanged` só sai do lançamento mais recente da wallet. Cada evento vira uma
`OutboxMessage`, gravada na mesma transação SQL da alteração. O publisher da outbox entrega os
eventos "pelo menos uma vez", e o consumidor descarta duplicatas pelo `eventId`.

Detalhes: [docs/architecture/integration-events.md](docs/architecture/integration-events.md)

## Configuração

Toda a configuração vem de variáveis de ambiente, listadas no `.env.example`. Um único `.env`
serve para o Docker Compose e para a aplicação.

A configuração é dividida em quatro partes (aplicação, banco, AWS e worker), para que cada pedaço
do sistema receba só o que precisa. A aplicação valida tudo com o Zod ao iniciar e, se algo estiver
errado, não sobe e mostra todos os problemas de uma vez. Endereços, credenciais e nomes de filas
são obrigatórios; o resto, como porta, nível de log, tentativas, leases e intervalos, tem valor
padrão.

Detalhes: [docs/architecture/configuration.md](docs/architecture/configuration.md)

## Banco de dados e migrations

O ORM é o **MikroORM** 7, o preferido do desafio, por trazer transações explícitas, lock
pessimista e Unit of Work. Uso dele as transações, o lock e o mapeamento, mas escrevo com comandos
explícitos, porque as triggers do banco dependem da ordem deles.

As migrations são escritas em SQL, porque as garantias do desafio precisam estar no banco, com
constraints e triggers. Toda migration é reversível, o arquivo nasce com data e hora no nome (como
no Flyway), e a aplicação não migra sozinha ao subir, para que várias instâncias não tentem migrar
ao mesmo tempo.

Detalhes: [docs/architecture/database-and-migrations.md](docs/architecture/database-and-migrations.md)

## Schema do banco

São cinco tabelas: `wallets`, `wager_transactions`, `wallet_ledger_entries`, `inbox_messages` e
`outbox_messages`. As garantias do desafio estão no schema:
- `UNIQUE` para a wallet por jogador e moeda, a idempotency key, o id externo, o lançamento por
  transação e a versão da wallet;
- `CHECK` para saldo nunca negativo, a conta de cada lançamento, os tipos, os estados e os códigos;
- índice único parcial para a reversão única;
- triggers que deixam o ledger imutável, impedem mudar uma transação terminal, conferem que cada
  lançamento continua o anterior e impedem reescrever um evento da outbox.

As regras que envolvem mais de uma tabela, como "o saldo bate com o último lançamento" e "toda
transação processada que mexe no saldo tem lançamento", são triggers adiadas, que rodam no
`COMMIT`. Juntas, elas garantem que nenhum saldo muda sem lançamento e que nenhum lançamento existe
sem a mudança de saldo.

Cada garantia tem um teste de integração que tenta quebrá-la no Postgres de verdade.

Detalhes: [docs/architecture/database-schema.md](docs/architecture/database-schema.md)

## Persistência

O MikroORM não mapeia as classes do domínio. Ele mapeia records, que são só o formato de cada
linha, e os mappers fazem a ponte: na ida, o objeto vira linha; na volta, a linha vira objeto pelo
`rehydrate`. Assim o domínio continua sem nenhum import de banco.

O `Money` vira duas colunas: o valor como texto com duas casas, num `NUMERIC(20,2)`, e a moeda. O
record declara o decimal no modo texto, então o valor nunca passa por `number`.

Cada repositório implementa uma porta da aplicação e tem poucos métodos, cada um com um SQL claro. Só
dois erros do banco viram erro de negócio, pelo nome da constraint: a wallet duplicada e o id
externo repetido com outra chave. Os casos de uso recebem uma unidade de trabalho, que abre a
transação SQL, entrega os repositórios ligados a ela e desfaz tudo se algo falhar, inclusive as
triggers adiadas do `COMMIT`.

Os ids são UUID versão 7, que começam pela hora e deixam os índices mais compactos. Ids e relógio
vêm de portas, para o domínio e os testes serem previsíveis.

Detalhes: [docs/architecture/persistence.md](docs/architecture/persistence.md)

## Submissão de transação e concorrência

O `SubmitWagerTransactionUseCase` é o caso de uso único para a API e para a fila. Tudo acontece numa
transação SQL só: trava a wallet com `SELECT ... FOR UPDATE`, faz o claim da idempotency key com
`INSERT ... ON CONFLICT DO NOTHING`, aplica as regras, grava o saldo, o lançamento, o resultado e os
eventos da outbox, e faz o `COMMIT`. Ou tudo entra, ou nada entra.

A wallet é travada antes do claim, e não depois. A chave estrangeira da transação para a wallet pega
um lock fraco na wallet, e duas apostas que inserem antes de travar ficam esperando uma pela outra.
Testei no Postgres, e ele derruba uma das duas com deadlock.

A mesma chave com o mesmo hash devolve o resultado gravado, com o saldo daquele momento e
`idempotentReplay: true`. Com outro hash, é conflito. Pedidos simultâneos com a mesma chave esperam
o primeiro no `UNIQUE` do banco, então 50 envios iguais ao mesmo tempo geram um débito só.

As regras são conferidas com a wallet travada: dono da wallet, moeda, referência, reversão única e
saldo. Cada falha vira uma rejeição gravada, com código estável. A wallet que não existe não vira
transação, porque a chave estrangeira exige a wallet.

A estratégia de concorrência é lock pessimista por wallet, nunca global. Escolhi esse lock, e não o
otimista com retry, porque a wallet é justamente o ponto de disputa: numa wallet muito usada, o
otimista perderia muitas tentativas. Por baixo do lock ficam outras barreiras: o `UPDATE`
condicionado à versão anterior, o `UNIQUE` da versão no ledger, a cadeia do ledger, o saldo nunca
negativo e as triggers adiadas. O custo é que uma mesma wallet processa uma operação por vez.

A abertura da wallet grava junto a transação `OPENING`, o lançamento e os eventos. Ela fica no
contexto de apostas, porque cria uma `WagerTransaction`.

Detalhes: [docs/architecture/wager-submission.md](docs/architecture/wager-submission.md)

## API HTTP

São sete rotas: abrir e consultar a wallet, listar o ledger, reconciliar a wallet, submeter e
consultar transações pelo id interno e pelo id do provedor. Os controllers só validam o pedido, chamam o caso de uso e montam a
resposta.

Cada situação tem um status HTTP próprio, igual em todas as rotas, para o provedor decidir sem ler
a mensagem: `200` processada, `202` esperando a referência, `400` pedido inválido, `409` conflito de
idempotência, `422` rejeitada por regra de negócio e `503` falha passageira, com `Retry-After`. Todo
erro tem um `code` estável, e um erro inesperado nunca mostra a mensagem interna.

A entrada é validada com o Zod, e a mesma regra gera o schema do Swagger. Campos a mais são
recusados, e o valor do dinheiro precisa vir como texto. O `Idempotency-Key` é obrigatório, o ledger
é paginado por um cursor opaco e estável, e todo pedido tem um correlation id que volta na resposta e
vai para os eventos.

Uma falha do Postgres chega de vários jeitos, inclusive como um erro de rede sem classe do MikroORM.
A infraestrutura reconhece todos eles e responde `503`.

Detalhes: [docs/architecture/http-api.md](docs/architecture/http-api.md)

## Consumidor da fila

O worker é um processo separado da API, saído do mesmo código (`src/worker.ts`). Ele lê a
`wager-transactions.fifo` e manda cada mensagem para o mesmo caso de uso da API, com as mesmas
regras, a mesma idempotência e o mesmo lock por wallet.

A inbox entra na mesma transação SQL da transação, do saldo, do ledger e da outbox, antes do lock da
wallet. Uma mensagem repetida, com o mesmo `messageId` e o mesmo conteúdo, não é processada de novo.
O ack só acontece depois do commit, então um worker morto entre os dois só faz a mensagem voltar e
ser reconhecida como repetida.

Resultado gravado, inclusive rejeição de negócio, recebe ack. O que nunca vai dar certo, como
mensagem inválida, conflito ou wallet inexistente, vai para a DLQ na hora, com o motivo. Falha
passageira volta para a fila com backoff exponencial, até 5 entregas; na última, a transação é
gravada como `FAILED`, quando o banco permite, e a mensagem vai para a DLQ. No SIGTERM, o worker
termina a mensagem em andamento, devolve as outras para a fila e sai com 0.

Detalhes: [docs/architecture/queue-consumer.md](docs/architecture/queue-consumer.md)

## Publisher da outbox

O publisher roda dentro de cada worker e manda os eventos da outbox para a `wagering-events.fifo`.
Cada rodada reserva até 100 eventos vencidos com `FOR UPDATE SKIP LOCKED` e um lease de 30 segundos
no `next_attempt_at`. A reserva termina na hora, e o envio, em lotes de 10 mandados juntos, acontece
fora de qualquer transação SQL.
Por isso, vários publishers rodam juntos sem pegar o mesmo evento e sem segurar o banco durante a
chamada à fila.

O evento aceito pela fila é marcado como publicado. O recusado ganha uma tentativa e a próxima hora
pelo backoff de 1 segundo a 5 minutos, sem limite, porque um evento não pode ser perdido. Se o
publisher morrer depois de enviar e antes de marcar, o lease vence e outro envia de novo. O
`MessageDeduplicationId` é o `eventId`, então a fila FIFO descarta essa cópia, e o
`MessageGroupId` é o `aggregateId`.

A ordem entre publishers diferentes não é garantida; quem consome ordena pelo `walletVersion`.

Detalhes: [docs/architecture/outbox-publisher.md](docs/architecture/outbox-publisher.md)

## Referências pendentes

Uma transação que chega antes da referência fica `PENDING_REFERENCE`, e o worker de pendentes, que
roda em cada worker, tenta de novo. Cada rodada reserva até 10 pendentes vencidas com
`FOR UPDATE SKIP LOCKED` e lease, e cada uma é tentada na sua própria transação SQL: trava a
wallet, lê a transação de novo e passa pelo mesmo `WagerTransactionProcessor` da submissão. Assim,
as regras, a reversão única e a ordem dos locks são as mesmas, e dois workers na mesma pendente
não aplicam nada duas vezes.

Enquanto a referência falta, a transação soma uma tentativa e agenda a próxima: 1 segundo,
dobrando até 5 minutos, até 10 tentativas, cerca de 8 minutos e meio. Escolhi esse limite porque
fora de ordem costuma durar segundos, oito minutos cobrem uma queda curta de fila ou de provedor, e
um estorno não deve ficar escondido por horas. Esgotado o limite, ela é rejeitada com
`REFERENCE_NOT_FOUND`, ou `REFERENCE_NOT_PROCESSED` se a referência existe mas não terminou, e o
`WagerTransactionRejected` vai para a outbox. Se a referência chega mas o crédito passaria do maior saldo
possível, a pendente é rejeitada com `AMOUNT_OUT_OF_RANGE`, em vez de ficar tentando para sempre.

O backoff vale enquanto a referência não existe. Quando uma transação termina, as pendentes que
esperam por ela vencem na hora, na mesma transação SQL, e o worker as aplica na rodada seguinte.
Esse `UPDATE` usa `SKIP LOCKED`, então a submissão nunca espera por uma pendente travada. As tentativas ficam na própria `wager_transactions`,
protegidas por `CHECK` e pela trigger.

Detalhes: [docs/architecture/pending-references.md](docs/architecture/pending-references.md)

## Health checks e documentação da API

`GET /health/live` diz se o processo está de pé, sem consultar nada externo. `GET /health/ready`
consulta o Postgres e confere se as três filas existem, com dois segundos de limite para cada um, e
responde `503` dizendo qual dependência caiu. Como as duas rotas são abertas, a resposta nunca
mostra a mensagem interna do erro, só um motivo genérico. A regra de "pronto ou não"
fica num caso de uso da camada de aplicação, e cada dependência é uma implementação de uma porta.

A especificação OpenAPI é gerada a partir do código, com o `@nestjs/swagger`. Ela fica em `/docs`
com a aplicação rodando e versionada em `docs/swagger/openapi.json`. Os testes falham se alguma
rota ficar sem descrição ou se o arquivo versionado ficar desatualizado.

`GET /metrics` expõe as métricas da instância no formato do Prometheus, com o `prom-client`, e é
aberta como os health checks.

Detalhes: [docs/architecture/health-and-api-documentation.md](docs/architecture/health-and-api-documentation.md)

## Observabilidade

A API e o worker escrevem uma linha JSON por log, com o `JsonLogger`, e respeitam o `LOG_LEVEL`.
Um contexto por requisição e por mensagem, com `AsyncLocalStorage`, faz todo log levar o
`correlationId` e, na fila, o `messageId`, o `providerId` e o `walletId`; o log de cada transação
leva também o `transactionId`. O logger só escreve uma lista fechada de campos, então um corpo de
pedido, um token ou um valor de aposta nunca chegam ao log.

As métricas ficam em `/metrics`, na API e no worker, que passou a ouvir na porta `WORKER_PORT` só
para isso e para os health checks: transações por canal, tipo e estado, duplicatas por tipo,
retries por origem, mensagens na DLQ por motivo, conflitos de lock, latência da submissão, o atraso
de cada publicação e a idade do evento pendente mais antigo da outbox. Os casos de uso avisam uma
porta de telemetria com eventos de negócio, e só o adapter conhece o `prom-client`.

Detalhes: [docs/architecture/observability.md](docs/architecture/observability.md)

## Reconciliação

`POST /wallets/:walletId/reconciliation` compara o saldo gravado com o saldo reconstruído pelo
ledger e devolve o formato do desafio: `storedBalance`, `calculatedBalance`, `difference`,
`consistent` e `checkedEntries`. Os dois saldos saem de uma única consulta SQL, que vê um só retrato
do banco; como o saldo e o lançamento entram no mesmo `COMMIT`, a reconciliação nunca acusa uma
divergência falsa no meio de uma aposta, e não trava nada.

Uma divergência não é corrigida: ela volta com `consistent: false`, vai para um aviso no log com os
valores e soma em `wallet_reconciliation_divergences_total`. Corrigir o saldo apagaria a evidência
do problema. A rota exige o scope `reconciliation:run`.

Detalhes: [docs/architecture/reconciliation.md](docs/architecture/reconciliation.md)

## Testes

Três grupos: unidade, integração e end-to-end. Nos testes de integração e end-to-end, nada de banco
ou fila é substituído por mock: eles usam o Postgres e o MiniStack de verdade. Os testes rodam num
banco separado, o `wagering_test`, para nunca mexer nos dados de desenvolvimento. Cada garantia do
schema tem um teste que tenta quebrá-la, dentro de uma transação desfeita no final.

Os casos de uso têm testes de unidade com repositórios em memória, para cobrir cada regra e cada
erro, e os mesmos fluxos rodam de novo no Postgres. Os testes de concorrência usam paralelismo real,
com uma conexão por chamada: as duas apostas de `80.00` sobre `100.00`, a mesma aposta 50 vezes,
wallets diferentes em paralelo e dois estornos juntos. Todos terminam conferindo que o saldo é igual
ao reconstruído pelo ledger.

O `bun run test:scenarios` sobe três instâncias da API e três workers e testa todos os casos de
sucesso e de erro, pela API e pela fila. Ele cobre a concorrência entre as instâncias, processos
mortos com `kill -9` e com SIGTERM no meio da carga e o Postgres parado e de volta. No fim, confere
as invariantes direto no banco.

Detalhes: [docs/architecture/testing.md](docs/architecture/testing.md)

## Teste de carga

O `bun run test:load` sobe três APIs e três workers e mede vazão e latência em quatro fases: wallets
distribuídas, uma wallet só, metade de replays e 2000 mensagens pela fila. Ele também conta as
conexões esperando lock, mede o atraso da outbox e, no fim, reconcilia cada wallet e confere as
invariantes no banco.

Nesta máquina, com tudo junto, foram cerca de 340 requisições por segundo com p95 de 190 ms nas
wallets distribuídas, e 115 com p95 de 540 ms numa wallet só, que é o preço do lock pessimista. Não
houve erro, `409`, `503` ou invariante quebrada. A fila e a outbox são limitadas pelo MiniStack, que
fica dez vezes mais lento com a fila cheia. O teste mostrou o publisher atrás da carga, e passei a
reservar 100 eventos por rodada, mandar os lotes de 10 em paralelo e gravar o resultado num
`UPDATE` só.

Detalhes: [docs/architecture/load-test.md](docs/architecture/load-test.md)

## Limitações

- **A autenticação está desligada.** O ponto de extensão está pronto e o desenho está em
  [autenticação](docs/architecture/authentication.md).
- **Uma wallet muito disputada põe as operações em fila**, uma de cada vez. É o preço do lock
  pessimista, medido no [teste de carga](docs/architecture/load-test.md).
- **A ordem dos eventos entre publishers não é garantida.** Quem consome ordena pelo
  `walletVersion`.
- **A reconciliação é por wallet, sob demanda.**
- **A outbox e a inbox crescem sem limite**, porque nenhuma linha antiga é apagada.
- **Os números de carga são de uma máquina só, com o MiniStack**, e dizem mais sobre o emulador do
  que sobre o SQS de verdade.
- **A imagem Docker leva as dependências de desenvolvimento**, porque o CLI do MikroORM que aplica
  as migrations é uma delas.
