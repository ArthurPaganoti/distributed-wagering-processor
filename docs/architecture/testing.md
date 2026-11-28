# Testes

São três grupos:

| Comando | O que testa | Precisa do Docker? |
|---|---|---|
| `bun run test` | Testes de unidade, em `tests/unit/` | Não |
| `bun run test:integration` | Banco e filas de verdade: migrations, comando de migrations, cada garantia do schema, repositórios, submissão de transações com concorrência real, filas, DLQ, o worker com filas temporárias e o publisher da outbox com dois publishers juntos | Sim |
| `bun run test:end-to-end` | A aplicação inteira subindo, inclusive como processo separado e com a autenticação ligada | Sim |
| `bun run test:scenarios` | A API e o worker de verdade, três instâncias de cada, contra o Postgres e o MiniStack: todos os casos de sucesso e de erro, concorrência, quedas e invariantes | Sim |
| `bun run test:load` | Vazão, latência, espera por lock e atraso da outbox com três instâncias de cada, e a correção depois da carga. Explicado em [teste de carga](load-test.md) | Sim |

Nos testes de integração e end-to-end, nada de banco ou fila é substituído por mock: eles conversam
com o Postgres e o MiniStack do `docker-compose.yml`, como o desafio exige. Só os testes de unidade
dos casos de uso usam repositórios em memória, explicados abaixo.

Testes que esperam a fila de propósito, como o que espera a mensagem voltar depois da visibilidade,
têm um limite de tempo explícito, maior que os 5 segundos padrão do Bun. Um desses testes levava
perto de 5 segundos e chegou a estourar o limite com o MiniStack ocupado, sem nenhum defeito no
código. Por isso o arquivo dos testes do worker define 30 segundos para todos os seus testes.

Todos os testes ficam em `tests/`, um tipo por pasta: `tests/unit/`, `tests/integration/` e
`tests/end-to-end/`. O que eles compartilham fica em `tests/support/`. Os testes de unidade seguem o
mesmo caminho do código que testam, então é fácil achar o teste de qualquer arquivo.

Os testes do schema, em `tests/integration/database/schema/`, tentam quebrar cada garantia do
banco. Eles usam o cliente de Postgres que já vem no Bun, para rodar SQL puro, e cada teste roda
numa transação desfeita no final. Assim, nenhum teste deixa dados para trás nem depende de outro.

Os casos de uso têm testes de unidade com repositórios em memória (`tests/support/in-memory-wagering.ts`),
que imitam o que o banco faz: o claim da chave, o conflito do id externo, a versão esperada da wallet
e o desfazer de tudo quando o trabalho falha. Eles servem para cobrir cada regra e cada erro com
rapidez. Eles não substituem o banco: os mesmos fluxos rodam de novo no Postgres de verdade, em
`tests/integration/wagering/`.

Os testes de concorrência rodam as chamadas ao mesmo tempo com `Promise.all`, cada uma numa conexão
própria do pool, então são transações simultâneas de verdade. Eles terminam conferindo que o saldo
da wallet é igual ao saldo reconstruído pelo ledger. Os testes que gravam de verdade não conseguem
apagar o que gravaram, porque o banco proíbe `DELETE`, então cada teste cria wallets e jogadores
novos, e o banco de testes é recriado pelas migrations no começo.

## Cenários contra a API

O `bun run test:scenarios` roda o `tests/scenarios/api-scenarios.ts`. Ele recria o banco de testes,
sobe três instâncias da API como processos separados e manda as chamadas por HTTP, alternando entre
as três. Depois, cria filas próprias para o cenário, sobe três workers e manda mensagens pela fila. Cada cenário confere a resposta e, quando importa, o que ficou gravado no Postgres. No fim,
ele mostra `ok` ou `FALHOU` em cada cenário e sai com erro se algum falhar.

| Grupo | O que cobre |
|---|---|
| Health e HTTP | Health checks sem autenticação, correlation id, rota e método inexistentes, corpo que não é JSON, payload grande demais, Swagger em cada instância |
| Wallets | Abertura com e sem saldo, duplicada, criação simultânea, cada entrada inválida, consulta |
| Transações | Cada tipo, cada código de rejeição, cada erro de entrada, sem gravar nada quando o pedido é recusado |
| Idempotência | Replay de cada resultado, o mesmo payload escrito de outro jeito, conflito por cada campo, chave por provedor, a mesma chave ao mesmo tempo com payloads diferentes |
| Referências | Cada combinação proibida, outra rodada, outra wallet, outro provedor, a própria transação, referência que ainda não chegou |
| Ledger | Paginação, cursor estável enquanto entram movimentos, leitura durante escritas, wallet aberta com zero |
| Observabilidade | Cada métrica da API e dos workers sobe com a operação que a causa, o log da API leva o `correlationId` e os ids da transação, o log da fila leva o `messageId`, cada worker responde o health na própria porta, e toda linha de log de todos os processos é JSON e não traz dinheiro |
| Reconciliação | O formato do desafio em cada instância, a reconciliação durante 100 apostas concorrentes sem divergência falsa, a divergência forçada na resposta e na métrica da instância, `404`, `400` e o banco fora do ar |
| Concorrência | As duas apostas de `80.00` sobre `100.00` dez vezes em instâncias diferentes, a mesma aposta 50 vezes, 30 apostas disputando o saldo, 20 wallets em paralelo, estornos simultâneos |
| Quedas | As três instâncias reiniciadas, uma instância morta com `kill -9` no meio de 300 apostas, o Postgres parado e de volta, uma instância sem banco |
| Fila | Cada tipo pela fila, entrega repetida, a mesma aposta em 50 mensagens nos três workers, as duas apostas de `80.00` pela fila, fila e API com a mesma chave nos dois sentidos, fila e API ao mesmo tempo na mesma wallet, cada motivo de DLQ, rejeição e pendente sem DLQ |
| Quedas do worker | Um worker morto com `kill -9` no meio de 200 mensagens, SIGTERM nos três no meio de 150 mensagens, o Postgres parado enquanto as mensagens chegam |
| Outbox | Os eventos de cada resultado chegam uma vez na fila de eventos com o envelope, o grupo e a deduplicação certos, nada do replay, 100 apostas em três APIs publicadas pelos três workers, a fila de eventos fora do alcance com retry, um worker morto com `kill -9` no meio de 602 eventos, SIGTERM no meio da publicação sem deixar evento reservado sem registro, o Postgres parado, a trigger que impede reescrever um evento |
| Invariantes no banco | Cada wallet reconciliada pela API sem divergência, saldo igual ao ledger em toda wallet, nenhum saldo negativo, versões sem buraco, um lançamento por transação que mexe no saldo, nenhuma reversão dupla, um evento por resultado, nenhum evento publicado antes de acontecer, colunas de dinheiro em `numeric(20,2)` e ledger que não aceita alteração |

Alguns cenários mexem no ambiente local: os de `kill -9` e de SIGTERM matam processos que o próprio
script subiu, e os do Postgres param o container `wagering-postgres` e ligam de novo, mesmo se o
cenário falhar. As filas do cenário são temporárias e apagadas no fim.
Os dados ficam no volume do Docker.

Os cenários de queda conferem que o processo morreu com trabalho em andamento e com parte dele já
confirmada. Sem essa conferência, ele passaria mesmo se a instância morresse antes da
primeira aposta, sem provar nada.

Os testes usam um banco separado, o `wagering_test`, que eles mesmos criam se não existir. Assim, rodar os
testes nunca mexe nos dados do banco de desenvolvimento.

As filas são do mesmo MiniStack do ambiente local, mas só os testes de configuração leem as filas
de verdade, para conferir os atributos que o compose criou. Todo teste que manda e recebe mensagens
usa filas temporárias, criadas com os mesmos atributos das reais e apagadas no fim, inclusive a fila de eventos dos workers que os testes sobem. Assim, eventos
que o worker local publicou na `wagering-events.fifo`, e que ninguém consome no ambiente local, não
atrapalham os testes.
