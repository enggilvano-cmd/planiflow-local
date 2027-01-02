/**
 * Caracterização de TODOS os tipos de operação da fila offline (syncOperation).
 * Fixa o comportamento antes da divisão do offlineSync em handlers (item 23):
 * qual função/tabela é chamada, com quais argumentos, e quando a operação
 * falha (fica na fila) ou é dada como concluída.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Supabase falso: registra cada chamada de tabela e devolve resultados programados
// ---------------------------------------------------------------------------
type DbResult = { data?: unknown; error?: unknown };
interface TableCall { table: string; ops: [string, unknown[]][] }

const tableCalls: TableCall[] = [];
const tableResults = new Map<string, DbResult[]>();
const nextResult = (table: string, r: DbResult): void => {
  tableResults.set(table, [...(tableResults.get(table) ?? []), r]);
};

function makeBuilder(table: string): Record<string, unknown> {
  const call: TableCall = { table, ops: [] };
  tableCalls.push(call);
  const b: Record<string, unknown> = {};
  for (const m of ['insert', 'update', 'delete', 'upsert', 'select', 'eq', 'in', 'single']) {
    b[m] = (...args: unknown[]) => { call.ops.push([m, args]); return b; };
  }
  b.then = (resolve: (v: unknown) => void) => {
    const queue = tableResults.get(table) ?? [];
    resolve(queue.length ? queue.shift() : { data: null, error: null });
  };
  return b;
}

const invoke = vi.fn();
const rpc = vi.fn();
const getUser = vi.fn();
const signOut = vi.fn(async () => ({ error: null }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: (...a: unknown[]) => getUser(...a), signOut: () => signOut() },
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    rpc: (...a: unknown[]) => rpc(...a),
    from: (t: string) => makeBuilder(t),
  },
}));

const queue = {
  getAll: vi.fn(async () => []),
  dequeue: vi.fn(async () => {}),
  updateRetries: vi.fn(async () => {}),
  markAsFailed: vi.fn(async () => {}),
  updateData: vi.fn(async () => {}),
};
vi.mock('@/lib/offlineQueue', () => ({ offlineQueue: queue }));

const db = {
  getCategories: vi.fn(async () => [{ name: 'Mercado', id: 'cat-1' }]),
  saveTempIdMapping: vi.fn(async () => {}),
  deleteLocalRecord: vi.fn(async () => {}),
  clearAll: vi.fn(async () => {}),
};
vi.mock('@/lib/offlineDatabase', () => ({ offlineDatabase: db }));

const toastWarning = vi.fn();
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: (...a: unknown[]) => toastWarning(...a) } }));

const { offlineSync } = await import('@/lib/offlineSync');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mgr = offlineSync as any;

const newCtx = () => ({ tempIdMap: new Map<string, string>(), pendingTempIds: new Set<string>() });
const op = (type: string, data: Record<string, unknown> = {}) => ({
  id: `op-${type}`, type, data, timestamp: Date.now(), retries: 0, status: 'pending',
});
const run = (type: string, data: Record<string, unknown> = {}, ctx = newCtx()) => mgr.syncOperation(op(type, data), ctx);
const ok = (data: unknown = { success: true }) => ({ data, error: null });
const callsTo = (table: string) => tableCalls.filter((c) => c.table === table);
const opNames = (c: TableCall) => c.ops.map(([m]) => m);

beforeEach(() => {
  vi.clearAllMocks();
  tableCalls.length = 0;
  tableResults.clear();
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });
  vi.spyOn(mgr, 'detectConflicts').mockResolvedValue(undefined);
});

describe('pré-condições', () => {
  it('sem usuário: falha (exceto logout)', async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(run('edit', { id: 'tx-1' })).rejects.toThrow('User not authenticated for sync');
    await expect(run('logout')).resolves.toBeUndefined();
  });

  it('tipo desconhecido: falha e fica na fila', async () => {
    await expect(run('tipo_inventado')).rejects.toThrow('Tipo de operação offline sem tratamento no sync: tipo_inventado');
  });
});

describe('transações (Edge Functions / RPC atômicas)', () => {
  it('transaction: atomic-transaction com client_id e registra o ID real do temporário', async () => {
    invoke.mockResolvedValue(ok({ success: true, transaction: { id: 'real-1' } }));
    const ctx = newCtx();
    ctx.pendingTempIds.add('temp-1');
    await run('transaction', { id: 'temp-1', description: 'x', amount: 5 }, ctx);

    const [fn, { body }] = invoke.mock.calls[0];
    expect(fn).toBe('atomic-transaction');
    expect(body.transaction).toMatchObject({ description: 'x', amount: 5 });
    expect(body.transaction.id).toBeUndefined();
    expect(typeof body.transaction.client_id).toBe('string');
    expect(ctx.tempIdMap.get('temp-1')).toBe('real-1');
    expect(ctx.pendingTempIds.has('temp-1')).toBe(false);
    expect(db.saveTempIdMapping).toHaveBeenCalledWith('temp-1', 'real-1');
    expect(db.deleteLocalRecord).toHaveBeenCalledWith('temp-1');
  });

  it('transaction: success=false do servidor falha', async () => {
    invoke.mockResolvedValue(ok({ success: false, error: 'saldo' }));
    await expect(run('transaction', { description: 'x' })).rejects.toThrow('Criar lançamento: saldo');
  });

  it('transaction: criação já mapeada numa rodada anterior não é reenviada', async () => {
    const ctx = newCtx();
    ctx.tempIdMap.set('temp-1', 'real-1');
    await run('transaction', { id: 'temp-1' }, ctx);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('edit: usa transaction_id ou id; sem ID falha', async () => {
    invoke.mockResolvedValue(ok());
    await run('edit', { id: 'tx-1', updates: { amount: 3 } });
    expect(invoke).toHaveBeenCalledWith('atomic-edit-transaction', { body: { id: 'tx-1', updates: { amount: 3 }, transaction_id: 'tx-1' } });
    await run('edit', { transaction_id: 'tx-2' });
    expect(invoke.mock.calls[1][1].body.transaction_id).toBe('tx-2');
    await expect(run('edit', { updates: {} })).rejects.toThrow('Editar lançamento: operação sem ID do lançamento');
  });

  it('edit_fixed_series: RPC com updates; sem parent_id é falha permanente', async () => {
    rpc.mockResolvedValue(ok([{ success: true }]));
    await run('edit_fixed_series', { parent_id: 'p-1', updates: { amount: 9 } });
    expect(rpc).toHaveBeenCalledWith('atomic_edit_fixed_series', { p_user_id: 'user-1', p_parent_id: 'p-1', p_updates: { amount: 9 } });
    await expect(run('edit_fixed_series', {})).rejects.toThrow('Editar série fixa: operação sem ID da série');
  });

  it('delete: aceita p_transaction_id / transaction_id / id e escopo padrão current', async () => {
    rpc.mockResolvedValue(ok([{ success: true }]));
    await run('delete', { transaction_id: 'tx-9' });
    expect(rpc).toHaveBeenCalledWith('atomic_delete_transaction', { p_user_id: 'user-1', p_transaction_id: 'tx-9', p_scope: 'current' });
    await run('delete', { p_transaction_id: 'tx-8', scope: 'all' });
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_transaction_id: 'tx-8', p_scope: 'all' });
    await expect(run('delete', {})).rejects.toThrow('Excluir lançamento: operação sem ID do lançamento');
  });

  it('delete: "Transaction not found" é sucesso idempotente; outro erro falha', async () => {
    rpc.mockResolvedValueOnce(ok([{ success: false, message: 'Transaction not found' }]));
    await expect(run('delete', { id: 'tx-1' })).resolves.toBeUndefined();
    rpc.mockResolvedValueOnce(ok([{ success: false, message: 'Unauthorized access' }]));
    await expect(run('delete', { id: 'tx-1' })).rejects.toThrow('Excluir lançamento: Unauthorized access');
  });

  it('delete de registro que nunca chegou ao servidor: concluída sem chamar nada', async () => {
    await run('delete', { id: 'temp-x' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('dependência ainda na fila: adia', async () => {
    const ctx = newCtx();
    ctx.pendingTempIds.add('temp-acc');
    await expect(run('edit', { id: 'tx-1', account_id: 'temp-acc' }, ctx)).rejects.toThrow('aguardando criação de temp-acc');
  });

  it('transfer: atomic-transfer com client_id; IDs locais opcionais são descartados', async () => {
    invoke.mockResolvedValue(ok());
    await run('transfer', { from_account_id: 'a', to_account_id: 'b', amount: 10, origin_transaction_id: 'temp-o' });
    const [fn, { body }] = invoke.mock.calls[0];
    expect(fn).toBe('atomic-transfer');
    expect(body.transfer).toMatchObject({ from_account_id: 'a', to_account_id: 'b', amount: 10 });
    expect(body.transfer.origin_transaction_id).toBeUndefined();
    expect(typeof body.transfer.client_id).toBe('string');
  });

  it('credit_payment: atomic-pay-bill com o payload e client_id', async () => {
    invoke.mockResolvedValue(ok());
    await run('credit_payment', { credit_account_id: 'c', amount: 100 });
    const [fn, { body }] = invoke.mock.calls[0];
    expect(fn).toBe('atomic-pay-bill');
    expect(body).toMatchObject({ credit_account_id: 'c', amount: 100 });
    expect(typeof body.client_id).toBe('string');
  });

  it('add_fixed_transaction: start_date vira date, sem ID temporário, remove a cópia local', async () => {
    invoke.mockResolvedValue(ok());
    await run('add_fixed_transaction', { id: 'temp-f', start_date: '2026-12-05', description: 'Aluguel' });
    const [fn, { body }] = invoke.mock.calls[0];
    expect(fn).toBe('atomic-create-fixed');
    expect(body).toMatchObject({ date: '2026-12-05', description: 'Aluguel' });
    expect(body.id).toBeUndefined();
    expect(db.deleteLocalRecord).toHaveBeenCalledWith('temp-f');
  });

  it('add_fixed_transaction: dia 31 criado em fevereiro acerta a série depois de criar', async () => {
    invoke.mockResolvedValue({ data: { success: true, parent_id: 'p9' }, error: null });
    rpc.mockResolvedValue(ok([{ success: true }]));
    await run('add_fixed_transaction', { id: 'temp-g', date: '2027-02-28', day_of_month: 31, description: 'Aluguel' });
    expect(invoke.mock.calls[0][1].body.day_of_month).toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('atomic_edit_fixed_series', expect.objectContaining({ p_parent_id: 'p9', p_updates: { day_of_month: 31 } }));
  });
});

describe('parcelas', () => {
  const parcelas = (n: number) => Array.from({ length: n }, (_, i) => ({
    description: `P${i + 1}`, amount: 10, date: '2026-12-01', type: 'expense', account_id: 'a', status: 'pending',
  }));

  it('add_installments: cria cada parcela e grava metadados com a 1ª como pai', async () => {
    rpc
      .mockResolvedValueOnce(ok([{ success: true, transaction_id: 't1' }]))
      .mockResolvedValueOnce(ok([{ success: true, transaction_id: 't2' }]));
    await run('add_installments', { transactions: parcelas(2), total_installments: 2 });

    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['atomic_create_transaction_idem', 'atomic_create_transaction_idem']);
    const updates = callsTo('transactions').map((c) => c.ops);
    expect(updates).toEqual([
      [['update', [{ installments: 2, current_installment: 1, parent_transaction_id: 't1' }]], ['eq', ['id', 't1']]],
      [['update', [{ installments: 2, current_installment: 2, parent_transaction_id: 't1' }]], ['eq', ['id', 't2']]],
    ]);
  });

  it('add_installments: payload inválido ou contagem divergente falha', async () => {
    await expect(run('add_installments', { total_installments: 2 })).rejects.toThrow('Invalid payload for add_installments');
    rpc.mockResolvedValue(ok([{ success: true, transaction_id: 't1' }]));
    await expect(run('add_installments', { transactions: parcelas(1), total_installments: 2 }))
      .rejects.toThrow('Erro ao registrar metadados das parcelas no sync');
  });
});

describe('contas e categorias', () => {
  it('add_account: insere com user_id e mapeia o temporário', async () => {
    nextResult('accounts', { data: { id: 'acc-real' }, error: null });
    const ctx = newCtx();
    await run('add_account', { id: 'temp-acc', name: 'Nubank', balance: 0 }, ctx);
    const [call] = callsTo('accounts');
    expect(call.ops[0]).toEqual(['insert', [{ name: 'Nubank', balance: 0, user_id: 'user-1' }]]);
    expect(opNames(call)).toEqual(['insert', 'select', 'single']);
    expect(ctx.tempIdMap.get('temp-acc')).toBe('acc-real');
  });

  it('add_account: erro do banco falha', async () => {
    nextResult('accounts', { data: null, error: { message: 'duplicada' } });
    await expect(run('add_account', { name: 'x' })).rejects.toMatchObject({ message: 'duplicada' });
  });

  it('edit_account / delete_account: update/delete pelo ID; erro falha', async () => {
    await run('edit_account', { account_id: 'acc-1', updates: { name: 'Novo' } });
    await run('delete_account', { account_id: 'acc-2' });
    const [edit, del] = callsTo('accounts');
    expect(edit.ops).toEqual([['update', [{ name: 'Novo' }]], ['eq', ['id', 'acc-1']]]);
    expect(del.ops).toEqual([['delete', []], ['eq', ['id', 'acc-2']]]);

    nextResult('accounts', { error: { message: 'bloqueado' } });
    await expect(run('delete_account', { account_id: 'acc-3' })).rejects.toThrow('Excluir conta: bloqueado');
  });

  it('add_category / edit_category / delete_category', async () => {
    nextResult('categories', { data: { id: 'cat-real' }, error: null });
    const ctx = newCtx();
    await run('add_category', { id: 'temp-cat', name: 'Lazer' }, ctx);
    await run('edit_category', { category_id: 'cat-1', updates: { color: '#fff' } });
    await run('delete_category', { category_id: 'cat-2' });
    const [add, edit, del] = callsTo('categories');
    expect(add.ops[0]).toEqual(['insert', [{ name: 'Lazer', user_id: 'user-1' }]]);
    expect(ctx.tempIdMap.get('temp-cat')).toBe('cat-real');
    expect(edit.ops).toEqual([['update', [{ color: '#fff' }]], ['eq', ['id', 'cat-1']]]);
    expect(del.ops).toEqual([['delete', []], ['eq', ['id', 'cat-2']]]);

    nextResult('categories', { error: { message: 'em uso' } });
    await expect(run('edit_category', { category_id: 'c', updates: {} })).rejects.toThrow('Editar categoria: em uso');
  });

  it('logout antigo da fila: só descarta (não desloga a sessão atual nem apaga a fila)', async () => {
    await run('logout');
    expect(signOut).not.toHaveBeenCalled();
    expect(db.clearAll).not.toHaveBeenCalled();
  });
});

describe('importações', () => {
  const linha = (over: Record<string, unknown> = {}) => ({
    description: 'Pão', amount: -5, date: '2026-12-01', type: 'expense', account_id: 'a', category: 'Mercado', ...over,
  });

  it('import_transactions: exclui substituídas ANTES, cria cada linha e grava metadados', async () => {
    const order: string[] = [];
    invoke.mockImplementation(async (fn: string) => {
      order.push(fn);
      return fn === 'atomic-delete-transaction'
        ? ok({ success: true })
        : ok({ success: true, replayed: false, transaction: { id: `n${order.length}` } });
    });
    await run('import_transactions', {
      replace_ids: ['old-1'],
      transactions: [linha(), linha({ description: 'Notebook', installments: 3, current_installment: 1, invoice_month: '2026-12' })],
    });

    expect(order).toEqual(['atomic-delete-transaction', 'atomic-transaction', 'atomic-transaction']);
    expect(invoke.mock.calls[0][1].body).toEqual({ transaction_id: 'old-1', scope: 'current' });
    const body = invoke.mock.calls[1][1].body;
    expect(body.transaction).toEqual({ description: 'Pão', amount: -5, date: '2026-12-01', type: 'expense', category_id: 'cat-1', account_id: 'a', status: 'completed' });
    expect(typeof body.client_id).toBe('string');
    const meta = callsTo('transactions');
    expect(meta).toHaveLength(1);
    expect(meta[0].ops[0]).toEqual(['update', [{ installments: 3, current_installment: 1, invoice_month: '2026-12', invoice_month_overridden: true }]]);
  });

  it('import_transactions: falha na exclusão aborta antes de importar', async () => {
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
    await expect(run('import_transactions', { replace_ids: ['old-1'], transactions: [linha()] })).rejects.toThrow('Excluir lançamento substituído old-1');
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('import_transactions: categoria inexistente é pulada; todas falhando falha', async () => {
    await expect(run('import_transactions', { transactions: [linha({ category: 'Nada' })] }))
      .rejects.toThrow('Todos os 1 lançamentos falharam na importação');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('import_transactions: falha parcial com servidor idempotente relança (retenta só o que falhou)', async () => {
    invoke
      .mockResolvedValueOnce(ok({ success: true, replayed: false, transaction: { id: 'n1' } }))
      .mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });
    await expect(run('import_transactions', { transactions: [linha(), linha({ description: 'B' })] }))
      .rejects.toThrow('Importação: 1 linha(s) falharam e serão tentadas de novo');
  });

  describe('transferências e pagamentos de cartão', () => {
    const planilha = [
      linha({ description: 'Pagamento Fatura', type: 'transfer', amount: 500, account_id: 'bb', to_account_id: 'c6', category: 'Transferência' }),
      linha(),
      linha({ description: 'Pagamento Recebido', type: 'income', amount: 500, account_id: 'c6', category: 'Transferência', invoice_month: '2026-11' }),
      linha({ description: 'Para BB', type: 'transfer', amount: 80, account_id: 'cart', to_account_id: 'bb', category: 'Transferência', status: 'pending' }),
      linha({ description: 'De Carteira', type: 'income', amount: 80, account_id: 'bb', category: 'Transferência', status: 'pending' }),
    ];
    const data = { transactions: planilha, pair_transfers: true, client_ids: ['k0', 'k1', 'k2', 'k3', 'k4'] };

    it('gravam o par de uma vez, com a chave da saída e o mês da fatura', async () => {
      nextResult('accounts', { data: [{ id: 'c6' }], error: null });
      invoke.mockResolvedValue(ok({ success: true, replayed: false, transaction: { id: 'n1' } }));
      await run('import_transactions', data);

      expect(invoke.mock.calls.map(([fn]) => fn)).toEqual(['atomic-pay-bill', 'atomic-transfer', 'atomic-transaction']);
      expect(invoke.mock.calls[0][1].body).toEqual({
        client_id: 'k0', credit_account_id: 'c6', debit_account_id: 'bb', amount: 500,
        payment_date: '2026-12-01', description: 'Pagamento Fatura', invoice_month: '2026-11',
      });
      expect(invoke.mock.calls[1][1].body).toEqual({
        client_id: 'k3',
        transfer: {
          from_account_id: 'cart', to_account_id: 'bb', amount: 80, date: '2026-12-01',
          outgoing_description: 'Para BB', incoming_description: 'De Carteira', status: 'pending',
        },
      });
      expect(invoke.mock.calls[2][1].body.client_id).toBe('k1');
    });

    it('recusa do servidor deixa a importação na fila', async () => {
      nextResult('accounts', { data: [{ id: 'c6' }], error: null });
      invoke.mockResolvedValue(ok({ success: true, replayed: false, transaction: { id: 'n1' } }));
      invoke.mockResolvedValueOnce(ok({ success: false, error: 'Period is locked' }));
      await expect(run('import_transactions', data)).rejects.toThrow('Period is locked');
    });

    it('sem conseguir ler os cartões, não grava nada', async () => {
      nextResult('accounts', { data: null, error: { message: 'sem rede' } });
      await expect(run('import_transactions', data)).rejects.toThrow('Buscar cartões: sem rede');
      expect(invoke).not.toHaveBeenCalled();
    });

    it('importação antiga na fila (sem a marca) segue linha a linha', async () => {
      invoke.mockResolvedValue(ok({ success: true, replayed: false, transaction: { id: 'n1' } }));
      await run('import_transactions', { ...data, pair_transfers: undefined });
      expect(invoke.mock.calls.every(([fn]) => fn === 'atomic-transaction')).toBe(true);
    });
  });

  it('import_transactions: falha parcial com servidor antigo só avisa (não duplica)', async () => {
    invoke
      .mockResolvedValueOnce(ok({ success: true, transaction: { id: 'n1' } }))
      .mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });
    await expect(run('import_transactions', { transactions: [linha(), linha({ description: 'B' })] })).resolves.toBeUndefined();
    expect(toastWarning).toHaveBeenCalledTimes(1);
  });

  it('import_categories: segue nas falhas; nenhuma importada falha', async () => {
    nextResult('categories', { error: { message: 'dup' } });
    await run('import_categories', { categories: [{ name: 'A' }, { name: 'B' }] });
    expect(callsTo('categories').map((c) => c.ops[0])).toEqual([
      ['insert', [{ name: 'A', user_id: 'user-1' }]],
      ['insert', [{ name: 'B', user_id: 'user-1' }]],
    ]);
    nextResult('categories', { error: { message: 'dup' } });
    await expect(run('import_categories', { categories: [{ name: 'C' }] })).rejects.toThrow('Nenhuma categoria foi importada com sucesso');
    await expect(run('import_categories', {})).rejects.toThrow('Invalid payload for import_categories');
  });

  it('import_categories: "Substituir" atualiza antes de criar, sem excluir', async () => {
    await run('import_categories', { categories: [{ name: 'B' }], updates: [{ id: 'cat-1', name: 'A', color: '#111111' }] });
    expect(callsTo('categories').map((c) => c.ops)).toEqual([
      [['update', [{ name: 'A', color: '#111111' }]], ['eq', ['id', 'cat-1']], ['eq', ['user_id', 'user-1']]],
      [['insert', [{ name: 'B', user_id: 'user-1' }]]],
    ]);
  });

  it('import_categories: só atualizações conclui; erro ao atualizar mantém na fila sem criar nada', async () => {
    await run('import_categories', { categories: [], updates: [{ id: 'cat-1', name: 'A' }] });
    nextResult('categories', { error: { message: 'sem permissão' } });
    await expect(run('import_categories', { categories: [{ name: 'B' }], updates: [{ id: 'cat-1', name: 'A' }] })).rejects.toThrow('Atualizar categoria A: sem permissão');
    expect(callsTo('categories').some((c) => opNames(c).includes('insert'))).toBe(false);
  });

  it('import_accounts: cria contas e Saldo Inicial só das que têm saldo', async () => {
    nextResult('accounts', { data: { id: 'a1', balance: 150 }, error: null });
    nextResult('accounts', { data: { id: 'a2', balance: 0 }, error: null });
    nextResult('accounts', { data: { id: 'a3', balance: -40 }, error: null });
    await run('import_accounts', { accounts: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });

    const [ins] = callsTo('transactions');
    const rows = ins.ops[0][1][0] as Record<string, unknown>[];
    expect(rows.map((r) => [r.account_id, r.amount, r.type, r.status, r.description])).toEqual([
      ['a1', 150, 'income', 'completed', 'Saldo Inicial'],
      ['a3', -40, 'expense', 'completed', 'Saldo Inicial'],
    ]);
  });

  it('import_accounts: "Substituir" atualiza a conta, sem excluir nem mexer no saldo', async () => {
    await run('import_accounts', { accounts: [], updates: [{ id: 'acc-1', name: 'A', color: '#111111' }] });
    expect(callsTo('accounts').map((c) => c.ops)).toEqual([
      [['update', [{ name: 'A', color: '#111111' }]], ['eq', ['id', 'acc-1']], ['eq', ['user_id', 'user-1']]],
    ]);
    expect(callsTo('transactions')).toHaveLength(0);
  });

  it('import_accounts: erro ao atualizar mantém na fila, sem criar as outras contas', async () => {
    nextResult('accounts', { error: { message: 'sem permissão' } });
    await expect(run('import_accounts', { accounts: [{ name: 'B' }], updates: [{ id: 'acc-1', name: 'A' }] })).rejects.toThrow('Atualizar conta A: sem permissão');
    expect(callsTo('accounts')).toHaveLength(1);
  });

  it('import_accounts: nenhuma criada falha', async () => {
    nextResult('accounts', { data: null, error: { message: 'x' } });
    await expect(run('import_accounts', { accounts: [{ name: 'A' }] })).rejects.toThrow('Nenhuma conta foi importada com sucesso');
  });
});

describe('limpar tudo', () => {
  it('clear_all_data: apaga transações, contas e categorias do usuário, nessa ordem', async () => {
    await run('clear_all_data');
    expect(tableCalls.map((c) => [c.table, c.ops])).toEqual([
      ['transactions', [['delete', []], ['eq', ['user_id', 'user-1']]]],
      ['accounts', [['delete', []], ['eq', ['user_id', 'user-1']]]],
      ['categories', [['delete', []], ['eq', ['user_id', 'user-1']]]],
    ]);
  });

  it('clear_all_data: erro do banco falha e mantém na fila (antes era dado como concluído)', async () => {
    nextResult('accounts', { error: { message: 'permission denied' } });
    await expect(run('clear_all_data')).rejects.toThrow('Limpar contas: permission denied');
    // não segue para as categorias depois de uma falha
    expect(callsTo('categories')).toHaveLength(0);
  });
});
