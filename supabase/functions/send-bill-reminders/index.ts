/**
 * Lembretes diários (chamada pelo pg_cron, com CRON_SECRET):
 * - despesas pendentes que vencem amanhã
 * - faturas de cartão com vencimento amanhã
 *
 * Envia via send-push-notification (service role), que entrega em todos os
 * aparelhos inscritos do usuário e descarta inscrições expiradas.
 * "Amanhã" é calculado no fuso de Brasília.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { requireCronSecret } from '../_shared/cron-auth.ts';

const TIMEZONE = 'America/Sao_Paulo';

interface Reminder {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** Data de amanhã (YYYY-MM-DD) e o dia do mês, no fuso informado */
export function tomorrowIn(timeZone: string, now = new Date()): { date: string; day: number } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return { date: d.toISOString().slice(0, 10), day: d.getUTCDate() };
}

const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // CRON_SECRET obrigatório (falha fechada)
    const denied = requireCronSecret(req);
    if (denied) return denied;

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const tomorrow = tomorrowIn(TIMEZONE);

    // Só quem tem aparelho inscrito recebe; evita varrer todo mundo à toa
    const { data: subs, error: subsError } = await supabase.from('push_subscriptions').select('user_id');
    if (subsError) throw subsError;
    const subscribedUsers = [...new Set((subs ?? []).map((s) => s.user_id as string))];

    if (subscribedUsers.length === 0) {
      return json({ success: true, message: 'No push subscriptions', date: tomorrow.date });
    }

    const [{ data: pending, error: txError }, { data: cards, error: accError }, { data: settingsRows, error: setError }] =
      await Promise.all([
        supabase
          .from('transactions')
          .select('id, description, amount, user_id')
          .eq('status', 'pending')
          .eq('type', 'expense')
          .eq('date', tomorrow.date)
          .in('user_id', subscribedUsers),
        supabase
          .from('accounts')
          .select('id, name, due_date, user_id')
          .eq('type', 'credit')
          .eq('due_date', tomorrow.day)
          .in('user_id', subscribedUsers),
        supabase
          .from('notification_settings')
          .select('user_id, notify_pending_transactions, notify_credit_bills')
          .in('user_id', subscribedUsers),
      ]);
    if (txError) throw txError;
    if (accError) throw accError;
    if (setError) throw setError;

    // Sem linha de preferências: vale o padrão da tabela (avisar os dois)
    const settings = new Map((settingsRows ?? []).map((s) => [s.user_id as string, s]));
    const wants = (userId: string, key: 'notify_pending_transactions' | 'notify_credit_bills') =>
      settings.get(userId)?.[key] ?? true;

    const byUser = new Map<string, Reminder[]>();
    const add = (userId: string, r: Reminder) => {
      if (!byUser.has(userId)) byUser.set(userId, []);
      byUser.get(userId)!.push(r);
    };

    // Despesas pendentes: um aviso por usuário (resumo quando houver várias)
    const pendingByUser = new Map<string, { description: string; amount: number }[]>();
    for (const tx of pending ?? []) {
      if (!wants(tx.user_id, 'notify_pending_transactions')) continue;
      if (!pendingByUser.has(tx.user_id)) pendingByUser.set(tx.user_id, []);
      pendingByUser.get(tx.user_id)!.push({ description: tx.description, amount: Math.abs(Number(tx.amount)) });
    }
    for (const [userId, list] of pendingByUser) {
      const total = list.reduce((s, t) => s + t.amount, 0);
      add(userId, {
        title: list.length === 1 ? 'Conta a pagar amanhã' : `${list.length} contas a pagar amanhã`,
        body: list.length === 1 ? `${list[0].description} - ${brl(total)}` : `Total de ${brl(total)}`,
        url: '/transactions',
        tag: `lembrete-contas-${tomorrow.date}`,
      });
    }

    for (const card of cards ?? []) {
      if (!wants(card.user_id, 'notify_credit_bills')) continue;
      add(card.user_id, {
        title: 'Fatura do cartão vence amanhã',
        body: `${card.name} - vencimento dia ${card.due_date}`,
        url: '/credit-bills',
        tag: `lembrete-fatura-${card.id}-${tomorrow.date}`,
      });
    }

    let notificationsSent = 0;
    let notificationsFailed = 0;

    for (const [userId, reminders] of byUser) {
      for (const r of reminders) {
        const { error } = await supabase.functions.invoke('send-push-notification', {
          body: { userId, title: r.title, body: r.body, url: r.url, tag: r.tag },
        });
        if (error) {
          notificationsFailed++;
          console.error('[send-bill-reminders] falha ao enviar', { userId, tag: r.tag, error: error.message });
        } else {
          notificationsSent++;
        }
      }
    }

    return json({
      success: true,
      message: 'Bill reminders processed',
      date: tomorrow.date,
      stats: {
        pendingTransactions: pending?.length ?? 0,
        creditBills: cards?.length ?? 0,
        notificationsSent,
        notificationsFailed,
        usersNotified: byUser.size,
      },
    });
  } catch (err) {
    const error = err as { message?: string };
    console.error('[send-bill-reminders]', error);
    return json({ error: error.message || 'Unknown error' }, 500);
  }
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
