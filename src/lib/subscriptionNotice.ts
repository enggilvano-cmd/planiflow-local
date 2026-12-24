import { differenceInCalendarDays, format, parseISO } from 'date-fns';

/**
 * Aviso de fim do teste grátis / da assinatura (tela e sino usam a mesma regra).
 *
 * Antes: só avisava se faltassem EXATAMENTE 30, 5, 2, 1 ou 0 dias (e só se o
 * app fosse aberto nesse dia), e a tela usava a data do teste grátis antes da
 * assinatura — assinante com teste antigo recebia a data errada.
 * Agora: a data vem do tipo de usuário e o aviso vale para a FAIXA inteira
 * (a partir de 30 dias), mostrado uma vez por faixa.
 */
export type NoticeBand = 'd30' | 'd7' | 'd3' | 'tomorrow' | 'today' | 'expired';

export interface NoticeProfile {
  role?: string | null;
  trial_expires_at?: string | null;
  subscription_expires_at?: string | null;
}

export interface SubscriptionNotice {
  band: NoticeBand;
  daysLeft: number;
  expiresAt: Date;
  isTrial: boolean;
  title: string;
  message: string;
  severity: 'reminder' | 'alert';
}

/** Data que vale para o tipo de usuário; admin e usuário comum não vencem. */
export function expiryFor(profile: NoticeProfile | null | undefined): { date: Date; isTrial: boolean } | null {
  if (!profile) {return null;}
  if (profile.role === 'trial' && profile.trial_expires_at) {return { date: parseISO(profile.trial_expires_at), isTrial: true };}
  if (profile.role === 'subscriber' && profile.subscription_expires_at) {return { date: parseISO(profile.subscription_expires_at), isTrial: false };}
  return null;
}

export function noticeBand(daysLeft: number): NoticeBand | null {
  if (daysLeft < 0) {return 'expired';}
  if (daysLeft === 0) {return 'today';}
  if (daysLeft === 1) {return 'tomorrow';}
  if (daysLeft <= 3) {return 'd3';}
  if (daysLeft <= 7) {return 'd7';}
  if (daysLeft <= 30) {return 'd30';}
  return null;
}

export function subscriptionNotice(profile: NoticeProfile | null | undefined, now: Date = new Date()): SubscriptionNotice | null {
  const exp = expiryFor(profile);
  if (!exp || Number.isNaN(exp.date.getTime())) {return null;}
  const daysLeft = differenceInCalendarDays(exp.date, now);
  const band = noticeBand(daysLeft);
  if (!band) {return null;}

  const what = exp.isTrial ? 'Seu teste grátis' : 'Sua assinatura';
  const ends = exp.isTrial ? 'termina' : 'vence';
  const ended = exp.isTrial ? 'terminou' : 'venceu';
  const next = exp.isTrial ? 'Assine para continuar usando o PlaniFlow.' : 'Renove para continuar usando o PlaniFlow sem interrupção.';
  const day = format(exp.date, 'dd/MM');

  const title =
    band === 'expired' ? `${what} ${ended}`
    : band === 'today' ? `${what} ${ends} hoje`
    : band === 'tomorrow' ? `${what} ${ends} amanhã`
    : `${what} ${ends} em ${daysLeft} dias`;
  const message =
    band === 'expired'
      ? (exp.isTrial ? 'Assine para voltar a usar todos os recursos.' : 'Renove para voltar a usar todos os recursos.')
      : `${exp.isTrial ? 'Termina' : 'Vence'} em ${day}. ${next}`;

  return {
    band,
    daysLeft,
    expiresAt: exp.date,
    isTrial: exp.isTrial,
    title,
    message,
    severity: band === 'expired' || band === 'today' || band === 'tomorrow' ? 'alert' : 'reminder',
  };
}

/** Chave para mostrar o aviso uma vez por faixa (muda se a data de vencimento mudar). */
export function noticeKey(n: Pick<SubscriptionNotice, 'band' | 'expiresAt'>): string {
  return `${n.band}:${format(n.expiresAt, 'yyyy-MM-dd')}`;
}
