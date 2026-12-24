import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import webpush from 'https://esm.sh/web-push@3.6.6'
import { requireCronSecret } from '../_shared/cron-auth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  // Rotina agendada: CRON_SECRET obrigatório (falha fechada)
  const denied = requireCronSecret(req)
  if (denied) return denied

  try {
    // Logger estruturado
    const logger = {
      info: (msg: string, data?: unknown) => console.log(`[INFO] ${msg}`, data || ''),
      error: (msg: string, error?: unknown) => console.error(`[ERROR] ${msg}`, error || ''),
      warn: (msg: string, data?: unknown) => console.warn(`[WARN] ${msg}`, data || ''),
    };

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // Configure web-push
    const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY')
    const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY')
    const vapidSubject = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@example.com'

    if (!vapidPublicKey || !vapidPrivateKey) {
      throw new Error('VAPID keys not configured')
    }

    webpush.setVapidDetails(
      vapidSubject,
      vapidPublicKey,
      vapidPrivateKey
    )

    // O tipo de usuário fica em user_roles. Antes a consulta pedia profiles.role,
    // coluna que não existe: a função falhava e ninguém era avisado.
    const { data: roles, error: rolesError } = await supabaseClient
      .from('user_roles')
      .select('user_id, role')
      .in('role', ['trial', 'subscriber'])
    if (rolesError) throw rolesError
    const roleByUser = new Map((roles ?? []).map((r: { user_id: string; role: string }) => [r.user_id, r.role]))
    const userIds = [...roleByUser.keys()]

    const { data: profiles, error: profilesError } = userIds.length === 0
      ? { data: [], error: null }
      : await supabaseClient
          .from('profiles')
          .select('user_id, is_active, trial_expires_at, subscription_expires_at')
          .in('user_id', userIds)
    if (profilesError) throw profilesError

    // Dias pelo calendário de Brasília (como no app)
    const dayKey = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d)
    const todayKey = dayKey(new Date())

    const notificationsToSend = []
    for (const profile of profiles ?? []) {
      const isTrial = roleByUser.get(profile.user_id) === 'trial'
      const iso = isTrial ? profile.trial_expires_at : profile.subscription_expires_at
      if (!iso) continue
      const expKey = dayKey(new Date(iso))
      const diffDays = Math.round((Date.parse(expKey) - Date.parse(todayKey)) / 86400000)

      // Roda todo dia: avisa ao ENTRAR em cada faixa (30, 7 e 3 dias, amanhã,
      // hoje) e no dia seguinte ao vencimento (a conta já pode estar desativada)
      if (![30, 7, 3, 1, 0, -1].includes(diffDays)) continue
      if (!profile.is_active && diffDays !== -1) continue

      const what = isTrial ? 'Seu teste grátis' : 'Sua assinatura'
      const ends = isTrial ? 'termina' : 'vence'
      const [, mm, dd] = expKey.split('-')
      let title: string
      let body: string
      if (diffDays === -1) {
        title = `${what} ${isTrial ? 'terminou' : 'venceu'}`
        body = isTrial ? 'Assine para voltar a usar todos os recursos.' : 'Renove para voltar a usar todos os recursos.'
      } else {
        title = diffDays === 0 ? `${what} ${ends} hoje`
          : diffDays === 1 ? `${what} ${ends} amanhã`
          : `${what} ${ends} em ${diffDays} dias`
        body = `${isTrial ? 'Termina' : 'Vence'} em ${dd}/${mm}. ${isTrial ? 'Assine para continuar usando o PlaniFlow.' : 'Renove para continuar usando o PlaniFlow sem interrupção.'}`
      }

      notificationsToSend.push({ userId: profile.user_id, title, body })
    }

    logger.info(`Found ${notificationsToSend.length} users to notify`)

    // Send notifications
    const results = []
    for (const notification of notificationsToSend) {
      // Get subscriptions for user
      const { data: subscriptions } = await supabaseClient
        .from('push_subscriptions')
        .select('*')
        .eq('user_id', notification.userId)

      if (!subscriptions || subscriptions.length === 0) continue

      for (const sub of subscriptions) {
        try {
          const pushSubscription = {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth
            }
          }

          await webpush.sendNotification(
            pushSubscription,
            JSON.stringify({
              title: notification.title,
              body: notification.body,
              icon: '/pwa-icon-192.png',
              badge: '/badge-96.png',
              url: '/profile' // Action URL
            })
          )
          results.push({ userId: notification.userId, status: 'sent' })
        } catch (err) {
          const error = err as { statusCode?: number; message?: string };
          console.error(`Error sending to user ${notification.userId}:`, error)
          
          // If 410 Gone, remove subscription
          if (error.statusCode === 410) {
            await supabaseClient
              .from('push_subscriptions')
              .delete()
              .eq('id', sub.id)
          }
          
          results.push({ userId: notification.userId, status: 'error', error: error.message || 'Unknown error' })
        }
      }
    }

    return new Response(
      JSON.stringify({ success: true, results }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (err) {
    const error = err as { message?: string };
    console.error('Error:', error)
    return new Response(
      JSON.stringify({ error: error.message || 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
