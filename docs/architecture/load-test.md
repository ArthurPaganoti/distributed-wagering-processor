# Teste de carga

O desafio deixa o teste de carga como diferencial opcional. Fiz o `bun run test:load` para medir a
vazão e a latência com três instâncias da API e três workers, ver onde está o gargalo e, mais
importante, provar que nenhuma invariante quebra debaixo de carga.

## Como rodar

```bash
docker compose up -d --wait
bun run test:load
```

Ele usa o banco `wagering_test` e filas temporárias, como os cenários, e nunca mexe nos dados de
desenvolvimento. Não pode rodar junto com o `bun run test:scenarios`, porque os dois usam o mesmo
banco de testes. O relatório sai no terminal e num arquivo Markdown na pasta temporária, ou no
caminho de `LOAD_TEST_REPORT`. O processo sai com erro se alguma verificação de correção falhar ou
se alguma mensagem da fila não for aplicada.

| Variável | Padrão | O que é |
|---|---|---|
| `LOAD_TEST_PHASE_SECONDS` | `15` | Duração de cada fase HTTP |
| `LOAD_TEST_CONCURRENCY` | `32` | Clientes HTTP simultâneos |
| `LOAD_TEST_WALLETS` | `200` | Wallets abertas para a carga |
| `LOAD_TEST_QUEUE_MESSAGES` | `2000` | Mensagens mandadas para a fila |
| `LOAD_TEST_REPORT` | Pasta temporária | Onde salvar o relatório |

## Metodologia

O script sobe três APIs (portas `3301` a `3303`) e três workers (`3311` a `3313`) como processos
separados, com `LOG_LEVEL=warn`, e distribui as requisições entre as APIs em rodízio. Cada cliente
manda uma requisição, espera a resposta e manda a próxima, então a concorrência é exatamente o
número de clientes.

| Fase | O que faz | O que mede |
|---|---|---|
| Wallets distribuídas | Apostas e ganhos de `1.00` em wallets sorteadas entre as 200 | A vazão quando as wallets quase não disputam o lock |
| Wallet quente | Todas as apostas na mesma wallet | O pior caso do lock pessimista: tudo em fila numa linha só |
| Replays e pedidos novos | Metade repete pedidos da primeira fase, metade é nova | O custo da idempotência e se os replays são reconhecidos |
| Fila | 2000 mensagens, cada uma numa wallet sorteada, consumidas pelos três workers | Do envio até o `processed_at` da inbox |

Durante as fases, o script também:

- consulta o `pg_stat_activity` a cada 100 ms e conta as conexões esperando lock;
- consome a fila de eventos, como faria um sistema de fora, para a fila não crescer sem parar;
- no fim, espera a outbox esvaziar e calcula, com SQL, o atraso entre a gravação e a publicação de
  cada evento da rodada.

Depois da carga, ele confere a correção:

- reconcilia pela API cada wallet usada;
- confere direto no banco que o saldo de toda wallet bate com o ledger;
- que nenhum saldo é negativo;
- e que nenhuma transação tem mais de um lançamento.

A conta dos percentis usa o método do posto mais próximo e fica em `tests/load/load-statistics.ts`,
com testes de unidade, assim como o relatório.

## Resultado nesta máquina

| Item | Valor |
|---|---|
| Sistema | Linux 7.3.5 |
| CPU | Intel Core i5-11300H, 8 núcleos lógicos |
| Memória | 23.2 GB |
| Bun | 1.4.5 |
| PostgreSQL | 18.6, no Docker |
| Fila | MiniStack, no Docker |

Tudo roda na mesma máquina: as seis instâncias, o Postgres, o MiniStack e o próprio script que gera
a carga. Os números servem para comparar e achar gargalos, não como capacidade de produção.

### Fases HTTP

| Fase | Requisições | Vazão (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Máximo (ms) | Erros | Replays reconhecidos |
|---|---|---|---|---|---|---|---|---|
| Wallets distribuídas | 5185 | 343.5 | 79.7 | 191.4 | 292.8 | 588.3 | 0% | 0 |
| Wallet quente | 1768 | 115.4 | 265.8 | 540.9 | 917.6 | 1142.1 | 0% | 0 |
| Replays e pedidos novos | 7214 | 479.5 | 59.1 | 133.3 | 182.1 | 301.2 | 0% | 3590 |

Todas as requisições responderam `200`. Nenhum `409`, nenhum `503` e nenhum conflito de lock contado
pelas instâncias. No pico, 29 conexões esperavam lock no Postgres, com média de 2.1.

### Fila e outbox

| Medida | Amostras | p50 (ms) | p95 (ms) | p99 (ms) | Máximo (ms) |
|---|---|---|---|---|---|
| Fila, do envio até aplicada | 2000 | 58392 | 87190 | 88543 | 89256 |
| Outbox, da gravação até a publicação | 25556 | 8332 | 46628 | 52074 | 53710 |

As 2000 mensagens foram aplicadas, e os 25556 eventos da rodada foram publicados e recebidos pelo
consumidor da fila de eventos. Nenhum ficou pendente.

### Correção

As 201 wallets reconciliadas pela API bateram com o ledger, nenhum saldo ficou negativo e nenhuma
transação ganhou dois lançamentos. Rodei o teste completo três vezes, e as três terminaram sem
nenhuma invariante quebrada.

## Análise

### A wallet quente

A wallet quente faz um terço da vazão das wallets distribuídas, com latência quatro vezes maior. É
o esperado: o lock pessimista por wallet põe as apostas da mesma wallet em fila, uma de cada vez. É
o preço da escolha que fiz em [submissão de transação](wager-submission.md): nada de saldo
negativo, de aposta perdida ou de retry no cliente. O pico de 29 conexões esperando lock é essa fila
aparecendo no Postgres. Mesmo assim, nenhuma requisição falhou e nenhum conflito virou erro, porque
esperar o lock não é conflito.

Uma wallet de verdade recebe poucas apostas por segundo, de um jogador só, então essa disputa toda
não deveria acontecer fora de um teste.

### Os replays

Os replays não passam pelo lock da wallet: o pedido repetido é achado pela chave de idempotência
antes. Por isso a fase com metade de replays tem a maior vazão e a menor latência. As 3590 respostas
marcadas como replay são exatamente os pedidos repetidos, e nenhum deles gerou lançamento novo.

### A fila e a outbox são limitadas pelo MiniStack

A fila e a outbox foram as partes lentas, e medi para achar onde estava o limite antes de culpar o
código:

| Medida | Resultado |
|---|---|
| Só a fase da fila, sem carga HTTP antes | 131.8 mensagens por segundo, p95 de 11.7 s |
| A fase da fila depois de 25 mil eventos na outbox | 13 a 20 mensagens por segundo |
| Uma rodada do publisher com 100 eventos, sem esperar a fila | reserva 5.8 ms, envio 28.2 ms, gravação 5.1 ms, cerca de 2500 eventos por segundo |
| O MiniStack sozinho, `SendMessageBatch` numa fila FIFO vazia | cerca de 2250 mensagens por segundo |
| O MiniStack sozinho, a mesma fila com 12 mil mensagens | cerca de 227 mensagens por segundo |

O MiniStack fica dez vezes mais lento quando a fila cresce. Durante a carga HTTP, a outbox gera mais
de 500 eventos por segundo, a fila de eventos cresce, e o MiniStack passa a responder devagar para
todo mundo, inclusive para a fila das apostas, que divide o mesmo processo. Por isso a fase da fila
cai de 131 para 13 a 20 mensagens por segundo quando vem depois da carga HTTP.

O código não é o gargalo: uma rodada do publisher sem a fila faz cerca de 2500 eventos por segundo. Contra o SQS de verdade, que não fica mais lento
com a fila cheia, o limite seria outro. Não tenho como medir isso aqui.

### O que o teste mudou no código

O primeiro teste mostrou o publisher da outbox bem atrás da carga, e mudei duas coisas:

- **Lotes maiores.** O publisher reservava 10 eventos por rodada, o máximo de um `SendMessageBatch`.
  Agora reserva 100 (`OUTBOX_BATCH_SIZE`) e manda os 10 lotes de 10 em paralelo. Um lote recusado não
  derruba os outros: só os eventos dele ganham nova tentativa.
- **Uma gravação só.** O registro do resultado fazia um `UPDATE` por evento. Agora é um único
  `UPDATE ... FROM (VALUES ...)` para a rodada inteira, mantendo a condição `published_at IS NULL`.

Sem a fila no caminho, a rodada foi de cerca de 750 para cerca de 2500 eventos por segundo. Com o
MiniStack, a drenagem de 20 mil eventos por três workers ficou igual, cerca de 300 por segundo,
porque o limite é o MiniStack. Mantive a mudança porque ela tira o publisher do caminho e porque, com
o SQS de verdade, o limite deixa de ser a fila.

## Limitações

- **Tudo na mesma máquina.** O gerador de carga disputa CPU com as seis instâncias, o Postgres e o
  MiniStack. Uma medida séria separaria o gerador e usaria o SQS de verdade.
- **O MiniStack não é o SQS.** Os números da fila e da outbox dizem mais sobre o emulador do que
  sobre o sistema.
- **Clientes fechados.** Cada cliente espera a resposta antes de mandar a próxima, então a carga se
  ajusta à velocidade do sistema. Um teste com taxa fixa mostraria a latência quando a carga passa do
  limite.
- **A latência da fila conta a espera na fila.** As 2000 mensagens são mandadas de uma vez, então a
  latência mede principalmente quanto tempo a última esperou a sua vez.

## Onde cada peça fica

| Peça | Arquivo |
|---|---|
| O script | `tests/load/load-test.ts` |
| Percentis e resumo de cada fase | `tests/load/load-statistics.ts` |
| O relatório em Markdown | `tests/load/load-report.ts` |
| Testes de unidade dos dois | `tests/unit/load/` |
