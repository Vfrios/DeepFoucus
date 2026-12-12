import { ObjectId } from 'mongodb';

export interface CreditCard {
  _id?: ObjectId;
  nome: string;
  bandeira: string;
  ultimosDigitos: string;
  diaFechamento: number;
  diaVencimento: number;
  limite?: number;
  responsavel: string;
  cor: string;
  ativo: boolean;
  criadoEm: Date;
  atualizadoEm: Date;
}

export function getSaoPauloParts(date: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

export function formatYearMonth(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function addMonthsToYearMonth(yearMonth: string, offset: number): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const total = (y * 12 + (m - 1)) + offset;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  return formatYearMonth(nextYear, nextMonth);
}

export function addMonthsToDate(date: Date, offset: number): Date {
  if (offset === 0) return new Date(date.getTime());
  const { year, month, day, hour, minute } = getSaoPauloParts(date);
  const totalMonths = (year * 12 + (month - 1)) + offset;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDay);
  const iso = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`;
  return new Date(iso);
}

/**
 * Calcula o mês de fatura ("YYYY-MM") para uma compra na data informada.
 * Se houver diaFechamento e o dia da compra for >= diaFechamento, entra na fatura do mês seguinte.
 */
export function computeBillingMonth(date: Date, diaFechamento?: number): string {
  const { year, month, day } = getSaoPauloParts(date);
  const base = formatYearMonth(year, month);
  if (diaFechamento && diaFechamento >= 1 && diaFechamento <= 31 && day >= diaFechamento) {
    return addMonthsToYearMonth(base, 1);
  }
  return base;
}

export function monthRangeFromYearMonth(yearMonth: string): { start: Date; end: Date } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const start = new Date(`${year}-${String(month).padStart(2, '0')}-01T00:00:00-03:00`);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const end = new Date(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00-03:00`);
  return { start, end };
}

export function splitInstallmentAmounts(totalAmount: number, installments: number): number[] {
  const totalCents = Math.round(totalAmount * 100);
  const baseCents = Math.floor(totalCents / installments);
  const remainder = totalCents - baseCents * installments;
  const amounts: number[] = [];
  for (let i = 0; i < installments; i += 1) {
    const cents = i === 0 ? baseCents + remainder : baseCents;
    amounts.push(Number((cents / 100).toFixed(2)));
  }
  return amounts;
}
