# Publisher da outbox

Os eventos de integração ficam gravados na `outbox_messages`, na mesma transação SQL da alteração
que os gerou (veja [eventos de integração](integration-events.md)). O publisher lê essa tabela e
manda cada evento para a fila `wagering-events.fifo`. É a seção 11 do desafio.

## Onde roda

O publisher roda dentro do worker (`src/worker.ts`), junto com o consumidor da fila. Não criei um
terceiro processo porque o worker já existe, já tem o banco e a fila e já sabe parar no SIGTERM.
Cada instância do worker é também um publisher, então três workers são três publishers lendo a
mesma outbox ao mesmo tempo.

A API não publica. Ela só grava na outbox, e a resposta HTTP nunca espera a fila de eventos.

## Uma rodada

Cada rodada do `PublishOutboxMessagesUseCase` (`src/integration/application/use-cases/publish-outbox-messages/`) faz:

1. **Reserva.** Um `UPDATE` pega até 100 eventos pendentes e vencidos, os mais antigos primeiro,
   com `FOR UPDATE SKIP LOCKED`, e muda o `next_attempt_at` deles para o fim do lease (30
   segundos). O `UPDATE` é a própria transação SQL e termina na hora.
2. **Envio.** Os eventos vão para a fila em lotes de 10, o máximo de um `SendMessageBatch`, todos
   ao mesmo tempo e já fora de qualquer transação SQL.
3. **Registro.** Os eventos aceitos ganham `published_at`. Os recusados, ou todos os de um lote que
   a fila não respondeu, ganham uma tentativa a mais e a próxima hora pelo backoff da
   `OutboxMessage`. O resultado da rodada inteira é gravado num único `UPDATE ... FROM (VALUES ...)`.
   O motivo de cada recusa, ou o erro do envio, vai num aviso do log.

Se a rodada achou eventos, a próxima começa na hora. Se não achou, o publisher espera 500 ms. Se a
rodada falhar, por exemplo com o banco fora do ar, ele registra o erro, espera um segundo e tenta
de novo. O processo nunca cai por causa disso.

### Por que um lease, e não o lock durante o envio

O jeito mais simples seria abrir uma transação, travar as linhas com `FOR UPDATE SKIP LOCKED`,
mandar para a fila e só então marcar e fazer o commit. Isso deixaria uma transação SQL aberta
durante uma chamada de rede. O desafio proíbe, e com razão: se a fila demora, a transação segura
uma conexão do banco e as linhas pelo tempo todo.

Com o lease, o `SKIP LOCKED` só separa os eventos entre os publishers no instante da reserva. Depois
disso, o que impede outro publisher de pegar o mesmo evento é o `next_attempt_at` no futuro. A
reserva não soma tentativa: um publisher que morre não gasta as tentativas do evento.

| Alternativa | Por que não usei |
|---|---|
| Lock durante o envio | Transação SQL aberta durante a chamada à fila |
| Uma coluna de dono (`claimed_by`) | O lease no `next_attempt_at` já resolve, sem coluna e sem limpeza |
| Advisory lock por evento | Some quando a conexão volta para o pool, difícil de acertar |

## O que acontece quando algo falha

| Situação | O que acontece |
|---|---|
| A fila recusa alguns eventos do lote | Só esses ganham tentativa e nova hora; os aceitos ficam publicados |
| A fila não responde ou não existe | Todos os eventos daquele lote de 10 ganham tentativa e nova hora; os lotes que foram aceitos ficam publicados |
| O banco cai durante a rodada | A rodada falha, o publisher espera um segundo e tenta de novo |
| O publisher morre depois de reservar | O lease vence e outro publisher pega os eventos |
| O publisher morre depois de enviar e antes de marcar | O lease vence e outro publisher envia de novo |
| Um publisher demora mais que o lease e grava depois de outro | Ele só grava os eventos que ainda estão pendentes; o que o outro já publicou fica como está |

O intervalo entre tentativas é o da `OutboxMessage`: 1, 2, 4, 8 segundos, até o máximo de cinco
minutos. Não há limite de tentativas. Um evento não pode ser perdido, então ele continua tentando
até a fila voltar.

## Entrega pelo menos uma vez

O último caso da tabela acima é o motivo de a entrega ser "pelo menos uma vez": o evento foi para a
fila, mas o banco não ficou sabendo. Duas barreiras seguram a duplicata:

- O `MessageDeduplicationId` é o `eventId`. O SQS FIFO descarta a segunda cópia que chega dentro de
  cinco minutos. Como o lease é de 30 segundos, o reenvio depois de uma queda cai nessa janela.
- O consumidor dos eventos deve descartar um `eventId` que já viu, como a nossa inbox faz com as
  mensagens de entrada.

O `MessageGroupId` é o `aggregateId`, então os eventos de uma mesma wallet ou transação ficam no
mesmo grupo da fila FIFO.

## O banco protege a outbox

Uma migration nova, `guard_outbox_message_changes`, criou uma trigger de `UPDATE` na
`outbox_messages`. Ela recusa:

- mudar o evento gravado (`id`, `aggregate_id`, `event_type`, `payload` ou `occurred_at`);
- tirar ou trocar o `published_at` de um evento já publicado;
- diminuir o `attempts`.

O publisher só mexe em `attempts`, `next_attempt_at` e `published_at`. Mesmo um bug no código não
consegue reescrever um evento que já saiu da transação que o criou.

## Limitações

- **A ordem entre publishers não é garantida.** Dentro de um lote, os eventos vão na ordem em que
  aconteceram. Mas dois publishers podem pegar dois lotes com eventos da mesma wallet e enviar ao
  mesmo tempo, e o segundo pode chegar antes. Quem consome deve usar o `walletVersion` do
  `WalletBalanceChanged` para ordenar. Garantir a ordem exigiria um publisher por grupo, o que
  limita a vazão.
- **A janela de deduplicação é de cinco minutos.** Se o publisher morrer depois de enviar e o
  evento só for reenviado mais de cinco minutos depois, a fila entrega duas cópias. Com o lease de
  30 segundos isso só acontece se nenhum publisher rodar nesse tempo, e o `eventId` continua
  servindo para descartar.
- **O lease precisa ser maior que um envio.** Se um envio demorar mais que o lease, outro publisher
  pode mandar o mesmo evento. A deduplicação da fila segura a cópia, mas o lease deve ficar bem
  acima do tempo de uma chamada à fila.

## Configuração

| Variável | Padrão | O que é |
|---|---|---|
| `OUTBOX_BATCH_SIZE` | `100` | Quantos eventos cada rodada reserva, de 1 a 1000 |
| `OUTBOX_LEASE_SECONDS` | `30` | Quanto tempo um evento reservado fica longe dos outros publishers |
| `OUTBOX_POLL_INTERVAL_MILLISECONDS` | `500` | Quanto tempo o publisher espera quando não acha nada |

A rodada reservava 10 eventos, o máximo de um `SendMessageBatch`, e gravava um `UPDATE` por evento.
O [teste de carga](load-test.md) mostrou o publisher atrás da carga, e passei a reservar 100, mandar
os lotes de 10 em paralelo e gravar a rodada de uma vez. Sem a fila no caminho, a rodada foi de
cerca de 750 para cerca de 2500 eventos por segundo. O lease de 30 segundos continua bem acima do
envio de uma rodada, que leva dezenas de milissegundos.

## Onde cada peça fica

| Peça | Pasta |
|---|---|
| `PublishOutboxMessagesUseCase` | `src/integration/application/use-cases/publish-outbox-messages/` |
| `OutboxStorePort` e `EventPublisherPort` | `src/integration/application/ports/` |
| `MikroOrmOutboxStore` | `infrastructure/database/repositories/` |
| `SqsEventPublisher` e `OutboxPublisherLoop` | `infrastructure/messaging/` |
| `PollingLoop` | `infrastructure/system/` |

A outbox fica em `integration/` porque ela é de todos os módulos: a wallet e as apostas gravam eventos
nela.

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/integration/application/use-cases/publish-outbox-messages/publish-outbox-messages.use-case.spec.ts` | A reserva com lease, o registro dos aceitos e o retry dos recusados ou de todos |
| `tests/unit/infrastructure/messaging/sqs-event-publisher.spec.ts` | O corpo, o grupo e a deduplicação de cada mensagem, e o resultado parcial |
| `tests/unit/infrastructure/system/polling-loop.spec.ts` | O loop: sem pausa quando acha trabalho, pausa, falha e parada |
| `tests/integration/database/schema/outbox-messages.integration.spec.ts` | Cada mudança que a trigger recusa |
| `tests/integration/messaging/outbox-publisher.integration.spec.ts` | Com o Postgres e o MiniStack: a reserva, o lease, duas reservas simultâneas, dois publishers na mesma outbox, a troca de publisher depois de uma queda, o reenvio descartado pela fila e o retry |
| `tests/end-to-end/worker.end-to-end.spec.ts` | O worker como processo de verdade publicando os eventos numa fila própria, e recusando subir com `OUTBOX_LEASE_SECONDS` ou `OUTBOX_POLL_INTERVAL_MILLISECONDS` inválidos |
| `tests/scenarios/api-scenarios.ts` | Três workers publicando os eventos das três APIs, a fila de eventos fora do alcance, um worker morto com `kill -9` no meio da publicação, SIGTERM no meio da publicação e o Postgres parado |
