import { describe, expect, it } from 'vitest';
import { nextReminderAt, parseReminderNaturalText } from './index';

describe('nextReminderAt', () => {
  it('advances keeping the time, clamping short months', () => {
    expect(nextReminderAt('2026-10-15T12:00:00.000Z', 'daily')).toBe('2026-10-16T12:00:00.000Z');
    expect(nextReminderAt('2026-10-15T12:00:00.000Z', 'weekly')).toBe('2026-10-22T12:00:00.000Z');
    expect(nextReminderAt('2026-01-31T12:00:00.000Z', 'monthly')).toBe('2026-02-28T12:00:00.000Z');
    expect(nextReminderAt('2026-10-15T12:00:00.000Z', 'yearly')).toBe('2027-10-15T12:00:00.000Z');
    expect(nextReminderAt('2026-10-15T12:00:00.000Z', 'none')).toBeNull();
  });
});

describe('parseReminderNaturalText', () => {
  const today = '2026-12-30';

  it('extracts explicit date, time and repeat', () => {
    const parsed = parseReminderNaturalText(
      'Me lembrar de pagar IPVA dia 15/01 às 10h todo ano',
      today,
    );
    expect(parsed.title).toBe('Pagar IPVA');
    expect(parsed.date).toBe('2027-01-15');
    expect(parsed.time).toBe('10:00');
    expect(parsed.repeat).toBe('yearly');
    expect(parsed.dueAt).toBe('2027-01-15T13:00:00.000Z');
  });

  it('handles relative dates and default time', () => {
    expect(parseReminderNaturalText('Comprar café amanhã', today)).toMatchObject({
      title: 'Comprar café',
      date: '2026-12-31',
      time: '09:00',
      repeat: 'none',
    });
    expect(
      parseReminderNaturalText('Enviar comprovante depois de amanhã 14:30', today),
    ).toMatchObject({
      title: 'Enviar comprovante',
      date: '2027-01-01',
      time: '14:30',
    });
    expect(parseReminderNaturalText('Revisar orçamento hoje às 18h', today)).toMatchObject({
      title: 'Revisar orçamento',
      date: '2026-12-30',
      time: '18:00',
    });
  });

  it('handles day of month rolling to next month and checklist items', () => {
    expect(parseReminderNaturalText('Pagar aluguel dia 10 todo mês', today)).toMatchObject({
      title: 'Pagar aluguel',
      date: '2027-01-10',
      repeat: 'monthly',
    });
    expect(parseReminderNaturalText('Separar documentos do IR', today)).toEqual({
      title: 'Separar documentos do IR',
      dueAt: null,
      date: null,
      time: null,
      repeat: 'none',
    });
  });
});
