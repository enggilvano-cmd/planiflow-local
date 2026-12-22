/**
 * Remove lançamentos-filho PENDENTES duplicados (auditoria 2026-12-21).
 *
 * Duplicata = mesmo pai + mesma data + mesma parcela + mesmo mês de fatura.
 * Em cada grupo mantém o concluído (se houver) ou o mais antigo; só apaga pendentes
 * idênticos ao mantido (valor, descrição, conta e categoria).
 *
 * Uso:
 *   node scripts/cleanup-duplicates.mjs            # simulação (não apaga nada)
 *   node scripts/cleanup-duplicates.mjs --apply    # apaga, após salvar backup
 *
 * Lê SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY do .env.local.
 * Backup das linhas apagadas: backups/duplicatas-<data>.json (fora do git).
 */
import fs from 'node:fs';

const APPLY = process.argv.includes('--apply');

const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const URL = env.SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL || !KEY) {
  console.error('Faltam SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY no .env.local');
  process.exit(1);
}
const headers = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function fetchAll(path) {
  let out = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(`${URL}/rest/v1/${path}`, { headers: { ...headers, Range: `${from}-${from + 999}` } });
    const page = await r.json();
    if (!Array.isArray(page)) throw new Error(JSON.stringify(page));
    out = out.concat(page);
    if (page.length < 1000) return out;
  }
}

const rows = await fetchAll('transactions?select=*&parent_transaction_id=not.is.null&order=created_at.asc,id.asc');

const groups = new Map();
for (const t of rows) {
  const key = [t.parent_transaction_id, t.date, t.current_installment ?? '', t.invoice_month ?? ''].join('|');
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(t);
}

const toDelete = [];
let skippedGroups = 0;
for (const arr of groups.values()) {
  if (arr.length < 2) continue;
  const completed = arr.filter((t) => t.status === 'completed');
  if (completed.length > 1) { skippedGroups++; continue; }
  const keep = completed[0] ?? arr[0];
  for (const t of arr) {
    if (t.id === keep.id || t.status !== 'pending') continue;
    const identical = Number(t.amount) === Number(keep.amount) && t.description === keep.description
      && t.account_id === keep.account_id && t.category_id === keep.category_id;
    if (identical) toDelete.push(t);
  }
}

const byYear = {};
for (const t of toDelete) byYear[t.date.slice(0, 4)] = (byYear[t.date.slice(0, 4)] || 0) + 1;
console.log(`Lançamentos-filho analisados: ${rows.length}`);
console.log(`Duplicatas pendentes a remover: ${toDelete.length}`, byYear);
console.log(`Grupos ignorados (mais de um concluído — revisar manualmente): ${skippedGroups}`);

if (!APPLY) {
  console.log('\nSimulação. Nada foi apagado. Rode com --apply para remover.');
  process.exit(0);
}
if (toDelete.length === 0) process.exit(0);

fs.mkdirSync('backups', { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupFile = `backups/duplicatas-removidas-${stamp}.json`;
fs.writeFileSync(backupFile, JSON.stringify(toDelete, null, 1));
console.log(`Backup salvo em ${backupFile}`);

let deleted = 0;
for (let i = 0; i < toDelete.length; i += 100) {
  const ids = toDelete.slice(i, i + 100).map((t) => t.id);
  const r = await fetch(
    `${URL}/rest/v1/transactions?id=in.(${ids.join(',')})&status=eq.pending`,
    { method: 'DELETE', headers: { ...headers, Prefer: 'return=minimal,count=exact' } },
  );
  if (!r.ok) {
    console.error(`Falha no lote ${i / 100 + 1}:`, r.status, await r.text());
    process.exit(1);
  }
  deleted += Number((r.headers.get('content-range') || '*/0').split('/')[1]) || 0;
  process.stdout.write(`\rRemovidos: ${deleted}/${toDelete.length}`);
}
console.log('\nConcluído.');
