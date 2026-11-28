# Reconciliação

A reconciliação confere se o saldo gravado de uma wallet bate com o saldo reconstruído pelo ledger.
É a rota pedida pelo desafio:

```
POST /wallets/:walletId/reconciliation
```

```json
{
  "walletId": "0192f291-27dd-7d3f-8071-5f8685deef37",
  "storedBalance": { "amount": "975.00", "currency": "BRL" },
  "calculatedBalance": { "amount": "975.00", "currency": "BRL" },
  "difference": { "amount": "0.00", "currency": "BRL" },
  "consistent": true,
  "checkedEntries": 42
}
```

| Campo | O que é |
|---|---|
| `storedBalance` | O saldo gravado na `wallets` |
| `calculatedBalance` | A soma dos créditos menos a soma dos débitos de todos os lançamentos da wallet |
| `difference` | `storedBalance` menos `calculatedBalance`. Positivo quando o saldo gravado está acima do ledger, negativo quando está abaixo |
| `consistent` | Se a diferença é zero |
| `checkedEntries` | Quantos lançamentos entraram na conta |

## Divergência

O desafio pede que uma divergência não seja corrigida em silêncio: ela tem que ser logada,
contabilizada em métrica e sinalizada na resposta. Quando a diferença não é zero:

| Onde | O quê |
|---|---|
| Resposta | `200` com `consistent: false` e a diferença com sinal |
| Log | Um aviso com a wallet, os dois saldos, a diferença e quantos lançamentos foram conferidos |
| Métrica | `wallet_reconciliation_divergences_total` sobe 1, e `wallet_reconciliations_total{result="divergent"}` também |

Nada é corrigido. Um saldo que não bate com o ledger é sinal de bug ou de alguém mexendo no banco
fora da aplicação, e "consertar" o saldo esconderia o problema e apagaria a evidência. Quem
investiga decide o que fazer, com o ledger intacto como prova.

A divergência responde `200`, e não um erro: a reconciliação funcionou, e o resultado dela é que a
wallet diverge. Um erro deixaria o operador sem os valores.

No uso normal, uma divergência não deveria acontecer. O banco já impede saldo sem lançamento e
lançamento sem saldo (veja [schema do banco](database-schema.md#por-que-verificações-adiadas)).
A reconciliação existe para provar isso de fora e para pegar o que escapar de todas as barreiras.

## Uma leitura só, sem lock

O saldo gravado e as somas do ledger saem de uma única consulta SQL: a wallet com um `LEFT JOIN`
nos lançamentos, agrupada. No Postgres, uma consulta inteira vê um único retrato do banco. Como o
saldo da wallet e o lançamento entram no mesmo `COMMIT`, a consulta vê os dois ou nenhum.

Por isso a reconciliação não trava a wallet e não atrasa nenhuma aposta, e mesmo assim nunca acusa
uma divergência falsa no meio de um movimento. Um teste de integração e um cenário reconciliam sem
parar enquanto entram apostas na mesma wallet, conferem que viram vários estados do ledger e que
nenhum deles divergiu.

| Alternativa | Por que não usei |
|---|---|
| Duas consultas, uma para o saldo e outra para o ledger | Entre as duas, uma aposta pode entrar, e a reconciliação acusaria uma divergência falsa |
| Travar a wallet com `FOR UPDATE` e depois somar | Segura as apostas da wallet durante a soma, sem ganho, já que a consulta única já é consistente |
| Transação `REPEATABLE READ` | Também funcionaria, mas é uma transação a mais para o que uma consulta resolve |

A consulta devolve a soma dos créditos e a soma dos débitos separadas, e a subtração é feita pelo
`Money`. Assim, um ledger corrompido com mais débito do que crédito vira um saldo calculado
negativo, que é reportado como divergência, em vez de quebrar a leitura.

## Onde cada peça fica

| Peça | Pasta |
|---|---|
| `WalletReconciliation` | `src/modules/wallet/domain/`: calcula a diferença e diz se está consistente |
| `ReconcileWalletUseCase` | `src/modules/wallet/application/use-cases/` |
| `reconciliationTotalsOf` | Na `WalletReaderPort` e no `MikroOrmWalletReader`, a consulta única |
| `ReconciliationRecorderPort` | `src/modules/wallet/application/ports/`: o caso de uso avisa o resultado, sem saber de log ou de métrica |
| `PrometheusReconciliationRecorder` | `infrastructure/observability/`: escreve o log e soma as métricas |
| A rota | `src/modules/wallet/adapters/inbound/http/wallets.controller.ts` |

## Métricas

As métricas usam o `prom-client` e ficam em `GET /metrics`, no formato texto do Prometheus. Escolhi
a biblioteca em vez de um contador próprio porque a [observabilidade](observability.md) também usa
gauges e histogramas, e o formato é o padrão para ser coletado. Ela fica só na infraestrutura: o
domínio e os casos de uso não importam nada dela.

`GET /metrics` é aberta, como os health checks, porque quem coleta métricas costuma não ter
credencial. Cada instância expõe as próprias métricas, e somar as instâncias é trabalho de quem
coleta.

| Métrica | Tipo | O que conta |
|---|---|---|
| `wallet_reconciliations_total{result}` | Contador | Reconciliações, com `result` igual a `consistent` ou `divergent` |
| `wallet_reconciliation_divergences_total` | Contador | Reconciliações que acharam divergência, pronta para um alerta |

## Autenticação

A rota exige o scope `reconciliation:run`, que já estava previsto na
[autenticação](authentication.md) para operações. Quem só lê wallets não reconcilia, e quem
reconcilia não lê nem movimenta wallets por essa permissão.

## Limitações

- **Uma wallet por chamada.** O desafio pede a rota por wallet. Reconciliar todas exige chamar a
  rota para cada uma. Um job que percorresse as wallets aos poucos seria o próximo passo.
- **A métrica é por instância.** Se as instâncias reiniciarem, os contadores voltam a zero, como em
  qualquer contador do Prometheus; quem coleta guarda o histórico.

## Testes

| Teste | O que prova |
|---|---|
| `tests/unit/modules/wallet/domain/value-objects/wallet-reconciliation.spec.ts` | A diferença com sinal, a consistência e a contagem inválida |
| `tests/unit/modules/wallet/application/use-cases/reconcile-wallet/reconcile-wallet.use-case.spec.ts` | O resultado é registrado, a divergência não corrige nada e a wallet inexistente |
| `tests/unit/infrastructure/observability/` | O log e as métricas de cada resultado, e a exposição no formato do Prometheus |
| `tests/integration/wallet/wallet-reconciliation.integration.spec.ts` | Com o Postgres: a soma de todo o ledger, a divergência forçada para cima e para baixo, e nenhuma divergência falsa com apostas entrando ao mesmo tempo |
| `tests/end-to-end/wallet-reconciliation.end-to-end.spec.ts` | Pela API: o formato exato do desafio, a divergência na resposta e em `/metrics`, `404` e `400` |
| `tests/end-to-end/wagering-api-authentication.end-to-end.spec.ts` | O scope `reconciliation:run`, e `/metrics` aberta |
| `tests/scenarios/api-scenarios.ts` | Nas três instâncias: o mesmo resultado em cada uma, a reconciliação durante 100 apostas concorrentes, a divergência forçada na métrica da instância que respondeu, o banco fora do ar e, no fim, cada wallet do banco reconciliada pela API |

Para forçar uma divergência, os testes desligam as triggers só na própria sessão
(`SET LOCAL session_replication_role = replica`) e mudam o saldo, e desfazem a mudança no fim. Sem
isso, o banco não deixaria criar a divergência.
