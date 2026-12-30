import { addDays, addMonths, clampDay, parseISODate, type ISODate } from '../dates';

export type ReminderRepeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface ParsedReminderDraft {
  title: string;
  dueAt: string | null;
  date: ISODate | null;
  time: string | null;
  repeat: ReminderRepeat;
}

const DEFAULT_TIME = '09:00';
const SAO_PAULO_OFFSET = '-03:00';

/**
 * Interpreta um texto livre em português para preencher um lembrete/checklist
 * ("Pagar IPVA dia 15/01 às 10h todo ano", "Comprar café amanhã", etc.).
 */
export function parseReminderNaturalText(raw: string, today: ISODate): ParsedReminderDraft {
  let working = raw.trim();
  if (!working) {
    return { title: '', dueAt: null, date: null, time: null, repeat: 'none' };
  }

  let repeat: ReminderRepeat = 'none';
  const repeatPatterns: [RegExp, ReminderRepeat][] = [
    [
      /(?<![a-zA-ZÀ-ÿ])(?:todo\s+o?\s*dia|todos\s+os\s+dias|diariamente|di[aá]ri[oa])(?![a-zA-ZÀ-ÿ])/i,
      'daily',
    ],
    [
      /(?<![a-zA-ZÀ-ÿ])(?:toda\s+semana|todas\s+as\s+semanas|semanalmente|semanal)(?![a-zA-ZÀ-ÿ])/i,
      'weekly',
    ],
    [
      /(?<![a-zA-ZÀ-ÿ])(?:todo\s+m[eê]s|todos\s+os\s+meses|mensalmente|mensal)(?![a-zA-ZÀ-ÿ])/i,
      'monthly',
    ],
    [/(?<![a-zA-ZÀ-ÿ])(?:todo\s+ano|todos\s+os\s+anos|anualmente|anual)(?![a-zA-ZÀ-ÿ])/i, 'yearly'],
  ];
  for (const [re, value] of repeatPatterns) {
    if (re.test(working)) {
      repeat = value;
      working = working.replace(re, ' ');
      break;
    }
  }

  let date: ISODate | null = null;
  const fullDateRe =
    /\b(?:(?:para|pro|pra|em|no|na|dia)\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/i;
  const fullDateMatch = working.match(fullDateRe);
  if (fullDateMatch) {
    const day = Number(fullDateMatch[1]);
    const month = Number(fullDateMatch[2]);
    let year = fullDateMatch[3] ? Number(fullDateMatch[3]) : parseISODate(today).year;
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      let candidate = clampDay(year, month, day);
      if (!fullDateMatch[3] && candidate < today) {
        year += 1;
        candidate = clampDay(year, month, day);
      }
      date = candidate;
      working = working.replace(fullDateMatch[0], ' ');
    }
  }

  if (!date) {
    if (/(?<![a-zA-ZÀ-ÿ])depois\s+de\s+amanh[aã](?![a-zA-ZÀ-ÿ])/i.test(working)) {
      date = addDays(today, 2);
      working = working.replace(/(?<![a-zA-ZÀ-ÿ])depois\s+de\s+amanh[aã](?![a-zA-ZÀ-ÿ])/i, ' ');
    } else if (/(?<![a-zA-ZÀ-ÿ])amanh[aã](?![a-zA-ZÀ-ÿ])/i.test(working)) {
      date = addDays(today, 1);
      working = working.replace(/(?<![a-zA-ZÀ-ÿ])amanh[aã](?![a-zA-ZÀ-ÿ])/i, ' ');
    } else if (/(?<![a-zA-ZÀ-ÿ])hoje(?![a-zA-ZÀ-ÿ])/i.test(working)) {
      date = today;
      working = working.replace(/(?<![a-zA-ZÀ-ÿ])hoje(?![a-zA-ZÀ-ÿ])/i, ' ');
    }
  }

  if (!date) {
    const dayOnlyRe = /\b(?:(?:para|pro|pra|no)\s+)?dia\s+(\d{1,2})\b/i;
    const dayOnlyMatch = working.match(dayOnlyRe);
    if (dayOnlyMatch) {
      const day = Number(dayOnlyMatch[1]);
      if (day >= 1 && day <= 31) {
        const t = parseISODate(today);
        let year = t.year;
        let month = t.month;
        if (day < t.day) {
          month += 1;
          if (month > 12) {
            month = 1;
            year += 1;
          }
        }
        date = clampDay(year, month, day);
        working = working.replace(dayOnlyMatch[0], ' ');
      }
    }
  }

  let time: string | null = null;
  const timePatterns = [
    /(?<![a-zA-ZÀ-ÿ])(?:[aà]s|as)\s+(\d{1,2})(?::(\d{2})|h(\d{2})?)(?![a-zA-ZÀ-ÿ])/i,
    /(?<![a-zA-ZÀ-ÿ])(?:[aà]s|as)\s+(\d{1,2})(?![a-zA-ZÀ-ÿ])(?!\s*(?:reais|r\$|x|vezes|parcelas|dias|meses|anos|%))/i,
    /\b(\d{1,2}):(\d{2})\b/,
    /\b(\d{1,2})h(\d{2})?\b/i,
  ];
  for (const re of timePatterns) {
    const m = working.match(re);
    if (!m) continue;
    const hour = Number(m[1]);
    const minute = Number(m[2] ?? m[3] ?? '0');
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      working = working.replace(m[0], ' ');
      break;
    }
  }

  if (time && !date) {
    date = today;
  }

  const dueAt = date
    ? new Date(`${date}T${time ?? DEFAULT_TIME}:00${SAO_PAULO_OFFSET}`).toISOString()
    : null;

  const cleaned = working
    .replace(/\s+/g, ' ')
    .replace(/\s*[,;.-]+\s*$/g, '')
    .replace(/^\s*(?:me\s+lembr(?:a|ar|e)(?:\s+de)?|lembrar(?:\s+de)?)\s+/i, '')
    .replace(/\s+(?:para|pro|pra|em|no|na|[aà]s|as|de|do|da)\s*$/i, '')
    .replace(/^\s*[,;.-]+\s*/g, '')
    .trim();

  const titleRaw = cleaned || raw.trim();
  const title = titleRaw.charAt(0).toUpperCase() + titleRaw.slice(1);

  return {
    title,
    dueAt,
    date,
    time: date ? (time ?? DEFAULT_TIME) : null,
    repeat,
  };
}

/**
 * Próximo horário de um lembrete que se repete (mantém a hora; mês curto usa o último
 * dia). `none` não tem próximo.
 */
export function nextReminderAt(dueAt: string, repeat: ReminderRepeat): string | null {
  if (repeat === 'none') return null;
  const d = new Date(dueAt);
  if (Number.isNaN(d.getTime())) throw new RangeError(`horário inválido: ${dueAt}`);
  if (repeat === 'daily' || repeat === 'weekly') {
    d.setUTCDate(d.getUTCDate() + (repeat === 'daily' ? 1 : 7));
    return d.toISOString();
  }
  const date = d.toISOString().slice(0, 10) as ISODate;
  const next = addMonths(date, repeat === 'monthly' ? 1 : 12);
  return `${next}${d.toISOString().slice(10)}`;
}
