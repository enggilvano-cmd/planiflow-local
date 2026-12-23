# Arquitetura de gravações (transações e saldos)

## Regra

**Toda gravação que afeta saldo passa pelas funções atômicas do banco.** Elas são a única
fonte da lógica de saldo, idempotência (`*_idem` + `idempotency_keys`) e checagem de dono
(`assert_user_access`). Não existe trigger de saldo em `transactions`: quem grava direto
na tabela deixa `accounts.balance` desatualizado.

Unidades: `accounts.balance` e `transactions.amount` em **reais**; `credit_limit` (limite) também em **reais**.

## Os dois caminhos permitidos

Os dois chamam as **mesmas** funções SQL, então o resultado é idêntico.

| Caminho | Quando | Onde |
|---|---|---|
| Edge Functions `atomic-transaction`, `atomic-transfer`, `atomic-create-fixed`, `atomic-pay-bill`, … | Fluxo online padrão (validação extra no servidor) | `useTransactionMutations`, `useTransferMutations`, … |
| RPCs `atomic_*` direto (`supabase.rpc(...)`) | Importação em lote, sincronização da fila offline | `useImportMutations`, `src/lib/offlineSync.ts` |

## Proteção automática (ESLint)

A regra `no-restricted-syntax` em `eslint.config.js` **bloqueia** `.from('transactions')`
seguido de `.insert/.update/.upsert/.delete`. Exceções legítimas ficam marcadas no código com:

```ts
// eslint-disable-next-line no-restricted-syntax -- <motivo>
```

Uma exceção só é aceita se for de um destes tipos:

1. **Só metadados**: parcelas, `invoice_month` etc., gravados depois da criação atômica.
   Não mexem em valor, status nem conta.
2. **Só pendentes**: ocorrências futuras de série fixa (`status: 'pending'`), que não entram no saldo.
3. **Seguida de recálculo**: edição do "Saldo Inicial", ou substituição de fixas na importação.
   Depois dela vem `supabase.rpc('recalculate_account_balance', { p_account_id })`.
4. **Saldo Inicial de conta recém-criada** com esse mesmo saldo (importação de contas).
5. **Limpar todos os dados**: as contas também são apagadas.
6. **Ferramenta de diagnóstico**: apaga só as próprias linhas `TEST:%`.

Para adicionar uma exceção nova, ela precisa caber em um desses tipos. Se não couber,
crie (ou use) uma função atômica no banco.

## Histórico

Auditoria item 22 (22/12/2026): havia um terceiro caminho, as mutações de
`useTransactions`, `validatedMutation`, `useOfflineFixedTransactionMutations` e
`useInfiniteTransactions`. A importação desse caminho gravava transações concluídas sem
atualizar saldo. Era código morto e foi removido.

Duas exceções reais foram corrigidas com recálculo:

- a substituição na importação de fixas;
- a edição do Saldo Inicial no hook offline.
