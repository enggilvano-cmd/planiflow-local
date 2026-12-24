import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import * as XLSX from 'https://esm.sh/xlsx@0.18.5';
import { withRetry } from '../_shared/retry.ts';
import { formatInUserTimezone, getTodayInUserTimezone, getUserTimezone } from '../_shared/timezone.ts';
import { fromZonedTime } from 'https://esm.sh/date-fns-tz@3.2.0';
import { requireCronSecret } from '../_shared/cron-auth.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface BackupSchedule {
  id: string;
  user_id: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  last_backup_at: string | null;
  next_backup_at: string | null;
}

/**
 * Todas as transações do usuário. O PostgREST devolve no máximo 1.000 linhas por
 * consulta, sem erro: antes o backup saía cortado. E o join tem de dizer a coluna
 * (accounts:account_id) — há duas FKs para accounts/categories (simples e
 * "same_user") e `accounts(name)` falhava com PGRST201 (ambíguo).
 */
const PAGE_SIZE = 1000;
// deno-lint-ignore no-explicit-any
async function fetchAllTransactions(supabase: any, userId: string): Promise<{ data: any[]; error: unknown }> {
  // deno-lint-ignore no-explicit-any
  const all: any[] = [];
  for (let page = 0; ; page++) {
    const from = page * PAGE_SIZE;
    const { data, error } = await withRetry(() => supabase
      .from('transactions')
      .select('*, accounts:account_id(name), categories:category_id(name)')
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1));
    if (error) {return { data: [], error };}
    all.push(...(data ?? []));
    if ((data ?? []).length < PAGE_SIZE) {break;}
  }
  return { data: all, error: null };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Logger estruturado
    const logger = {
      info: (msg: string, data?: unknown) => console.log(`[INFO] ${msg}`, data || ''),
      error: (msg: string, error?: unknown) => console.error(`[ERROR] ${msg}`, error || ''),
      warn: (msg: string, data?: unknown) => console.warn(`[WARN] ${msg}`, data || ''),
    };

    // CRON_SECRET obrigatório (falha fechada)
    const denied = requireCronSecret(req);
    if (denied) return denied;

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    logger.info('Starting scheduled backup generation...');

    // Buscar agendamentos ativos que precisam de backup com retry
    // Instante real (UTC). O fuso de Brasília só entra na formatação e no
    // horário da próxima execução; um Date "deslocado" atrasava tudo em 3h.
    const now = new Date();
    const { data: schedules, error: schedulesError } = await withRetry(
      () => supabase
        .from('backup_schedules')
        .select('*')
        .eq('is_active', true)
        .or(`next_backup_at.is.null,next_backup_at.lte.${now.toISOString()}`)
    );

    if (schedulesError) {
      console.error('Error fetching schedules:', schedulesError);
      throw schedulesError;
    }

    logger.info(`Found ${schedules?.length || 0} schedules to process`);

    const results = [];

    for (const schedule of schedules || []) {
      try {
        logger.info(`Processing backup for user ${schedule.user_id}`);
        
        // Buscar dados do usuário com retry
        const [accountsRes, categoriesRes, transactionsRes] = await Promise.all([
          withRetry(() => supabase.from('accounts').select('*').eq('user_id', schedule.user_id)),
          withRetry(() => supabase.from('categories').select('*').eq('user_id', schedule.user_id)),
          fetchAllTransactions(supabase, schedule.user_id),
        ]);

        if (accountsRes.error || categoriesRes.error || transactionsRes.error) {
          throw new Error('Error fetching user data');
        }

        // Criar workbook Excel
        const wb = XLSX.utils.book_new();

        // Sheet de contas
        const accountsData = (accountsRes.data || []).map((acc) => ({
          Nome: acc.name,
          Tipo: acc.type,
          Saldo: acc.balance,
          Limite: acc.credit_limit ?? '', // REAIS
          'Data Fechamento': acc.closing_date || '',
          'Data Vencimento': acc.due_date || '',
          Cor: acc.color,
        }));
        const accountsWs = XLSX.utils.json_to_sheet(accountsData);
        XLSX.utils.book_append_sheet(wb, accountsWs, 'Contas');

        // Sheet de categorias
        const categoriesData = (categoriesRes.data || []).map((cat) => ({
          Nome: cat.name,
          Tipo: cat.type,
          Cor: cat.color,
        }));
        const categoriesWs = XLSX.utils.json_to_sheet(categoriesData);
        XLSX.utils.book_append_sheet(wb, categoriesWs, 'Categorias');

        // Sheet de transações
        const transactionsData = (transactionsRes.data || []).map((tx) => ({
          Data: tx.date,
          Descrição: tx.description,
          Valor: tx.amount,
          Tipo: tx.type,
          Conta: tx.accounts?.name || '',
          Categoria: tx.categories?.name || '',
          Status: tx.status,
          'Mês Fatura': tx.invoice_month || '',
          Parcelas: tx.installments || '',
          'Parcela Atual': tx.current_installment || '',
        }));
        const transactionsWs = XLSX.utils.json_to_sheet(transactionsData);
        XLSX.utils.book_append_sheet(wb, transactionsWs, 'Lançamentos');

        // Converter para buffer
        const wbout = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        // Salvar no storage
        const timestamp = formatInUserTimezone(now, "yyyy-MM-dd'T'HH-mm-ss");
        const fileName = `${schedule.user_id}/backup-${timestamp}.xlsx`;

        const { error: uploadError } = await withRetry(
          () => supabase.storage
            .from('backups')
            .upload(fileName, wbout, {
              contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              upsert: false,
            })
        );

        if (uploadError) {
          console.error('Upload error:', uploadError);
          throw uploadError;
        }

        // Registrar no histórico com retry
        await withRetry(
          () => supabase.from('backup_history').insert({
            user_id: schedule.user_id,
            file_path: fileName,
            file_size: wbout.byteLength,
            backup_type: 'scheduled',
          })
        );

        // Calcular próximo backup
        const nextBackup = calculateNextBackup(schedule.frequency);

        // Atualizar agendamento com retry
        await withRetry(
          () => supabase
            .from('backup_schedules')
            .update({
              last_backup_at: now.toISOString(),
              next_backup_at: nextBackup.toISOString(),
            })
            .eq('id', schedule.id)
        );

        results.push({
          user_id: schedule.user_id,
          success: true,
          file_path: fileName,
        });

        logger.info(`Backup completed for user ${schedule.user_id}`);
      } catch (error) {
        console.error(`Error processing backup for user ${schedule.user_id}:`, error);
        results.push({
          user_id: schedule.user_id,
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        processed: schedules?.length || 0,
        results,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  } catch (error) {
    console.error('Fatal error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }
});

/** Próxima execução: 03:00 no fuso do usuário, 1 dia/semana/mês depois de hoje */
export function calculateNextBackup(frequency: 'daily' | 'weekly' | 'monthly', now = new Date()): Date {
  const tz = getUserTimezone();
  const [y, m, d] = getTodayInUserTimezone(tz, now).split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  if (frequency === 'daily') day.setUTCDate(day.getUTCDate() + 1);
  else if (frequency === 'weekly') day.setUTCDate(day.getUTCDate() + 7);
  else day.setUTCMonth(day.getUTCMonth() + 1);
  return fromZonedTime(`${day.toISOString().slice(0, 10)}T03:00:00`, tz);
}
