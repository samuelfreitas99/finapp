import {
  addDays,
  addMonths,
  diffDays,
  nextReminderAt,
  todayIn,
  yearMonthOf,
  type ISODate,
} from '@finapp/core';
import {
  reminderBodySchema,
  updateReminderBodySchema,
  type Reminder,
  type ReminderSuggestion,
} from '@finapp/shared';
import { and, desc, eq, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import {
  accounts,
  creditCards,
  notifications,
  reminders,
  transactions,
  userSettings,
} from '../../db/schema';
import { notFound } from '../../http/errors';
import { currentUser, requireUser } from '../../plugins/auth';
import { cardLedger } from '../cards/service';
import { spaceRole, userSpaces } from '../spaces/access';

type ReminderRow = typeof reminders.$inferSelect;

const MONTHS_PT = [
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
];

const toDto = (r: ReminderRow): Reminder => ({
  id: r.id,
  title: r.title,
  notes: r.notes,
  dueAt: r.dueAt?.toISOString() ?? null,
  repeat: r.repeat,
  done: r.doneAt !== null,
  doneAt: r.doneAt?.toISOString() ?? null,
});

function monthShort(ym: string): string {
  const m = Number(ym.slice(5, 7));
  return `${MONTHS_PT[m - 1] ?? ym.slice(5, 7)}/${ym.slice(0, 4)}`;
}

async function resolveActiveSpaceId(db: Db, userId: string): Promise<string | null> {
  const [settings] = await db
    .select({ activeSpaceId: userSettings.activeSpaceId })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  if (settings?.activeSpaceId) {
    const role = await spaceRole(db, userId, settings.activeSpaceId);
    if (role) return settings.activeSpaceId;
  }
  const spaces = await userSpaces(db, userId);
  return spaces[0]?.id ?? null;
}

/** Lembretes e checklist (por usuário). */
export function reminderRoutes(
  app: FastifyInstance,
  db: Db,
  today: () => ISODate = () => todayIn(),
) {
  const find = async (userId: string, id: string) => {
    const [row] = await db
      .select()
      .from(reminders)
      .where(and(eq(reminders.id, id), eq(reminders.userId, userId), isNull(reminders.deletedAt)));
    if (!row) throw notFound('Lembrete');
    return row;
  };

  app.get('/api/reminders', { preHandler: requireUser }, async (request) => {
    const user = currentUser(request);
    const rows = await db
      .select()
      .from(reminders)
      .where(
        and(
          eq(reminders.userId, user.id),
          isNull(reminders.deletedAt),
          // Concluídos aparecem por 7 dias.
          or(isNull(reminders.doneAt), sql`${reminders.doneAt} > now() - interval '7 days'`),
        ),
      )
      .orderBy(
        sql`${reminders.doneAt} asc nulls first`,
        sql`${reminders.dueAt} asc nulls last`,
        desc(reminders.createdAt),
      );
    return { items: rows.map(toDto) };
  });

  /** Sugestões de lembretes/checklist a partir dos dados reais do espaço ativo. */
  app.get('/api/reminders/suggestions', { preHandler: requireUser }, async (request) => {
    const user = currentUser(request);
    const spaceId = await resolveActiveSpaceId(db, user.id);
    if (!spaceId) return { items: [] as ReminderSuggestion[] };

    const t = today();
    const soon = addDays(t, 7);
    const [pendingRows, cardRows, accountRows, overduePlanned] = await Promise.all([
      db
        .select({ title: reminders.title })
        .from(reminders)
        .where(
          and(eq(reminders.userId, user.id), isNull(reminders.deletedAt), isNull(reminders.doneAt)),
        ),
      db
        .select()
        .from(creditCards)
        .where(
          and(
            eq(creditCards.spaceId, spaceId),
            isNull(creditCards.deletedAt),
            isNull(creditCards.archivedAt),
          ),
        ),
      db
        .select({
          id: accounts.id,
          name: accounts.name,
          initialDate: accounts.initialDate,
          lastReconciledAt: accounts.lastReconciledAt,
        })
        .from(accounts)
        .where(
          and(
            eq(accounts.spaceId, spaceId),
            isNull(accounts.deletedAt),
            isNull(accounts.archivedAt),
            isNull(accounts.parentAccountId),
          ),
        ),
      db
        .select({
          id: transactions.id,
          description: transactions.description,
          date: transactions.date,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.status, 'planned'),
            isNull(transactions.deletedAt),
            isNull(transactions.transferId),
            isNull(transactions.invoiceId),
            lt(transactions.date, t),
          ),
        )
        .limit(10),
    ]);

    const existingTitles = new Set(pendingRows.map((r) => r.title.trim().toLowerCase()));
    const suggestions: ReminderSuggestion[] = [];
    const pushIfNew = (s: ReminderSuggestion) => {
      if (suggestions.length >= 6) return;
      if (existingTitles.has(s.title.trim().toLowerCase())) return;
      existingTitles.add(s.title.trim().toLowerCase());
      suggestions.push(s);
    };

    // 1. Faturas fechadas/vencidas ou vencendo em até 7 dias
    const ledgers = await Promise.all(
      cardRows.map(async (card) => ({ card, ledger: await cardLedger(db, card, t) })),
    );
    for (const { card, ledger } of ledgers) {
      for (const row of ledger.rows) {
        if (row.status === 'paid' || row.remaining <= 0) continue;
        const isDueSoon =
          row.status === 'overdue' ||
          row.status === 'closed' ||
          (row.dueDate <= soon && row.dueDate >= t);
        if (!isDueSoon) continue;
        const title = `Pagar fatura ${card.name} (${monthShort(row.referenceMonth)})`;
        const dueDate = row.dueDate < t ? t : row.dueDate;
        pushIfNew({
          id: `invoice:${card.id}:${row.referenceMonth}`,
          title,
          notes:
            row.status === 'overdue'
              ? 'Fatura em atraso. Confira o valor antes de pagar.'
              : `Vencimento em ${row.dueDate.slice(8, 10)}/${row.dueDate.slice(5, 7)}.`,
          dueAt: new Date(`${dueDate}T09:00:00-03:00`).toISOString(),
          repeat: 'none',
          kind: 'invoice',
          link: `/cartoes/${card.id}`,
        });
      }
    }

    // 2. Fechamento do mês (dias 1 a 5)
    const dayOfMonth = Number(t.slice(8, 10));
    if (dayOfMonth >= 1 && dayOfMonth <= 5) {
      const prevYm = yearMonthOf(addMonths(t, -1));
      pushIfNew({
        id: `month_close:${prevYm}`,
        title: `Fazer fechamento de ${monthShort(prevYm)}`,
        notes: 'Revise pendências, saldos e guarde o resumo do mês.',
        dueAt: null,
        repeat: 'none',
        kind: 'month_close',
        link: '/fechamento',
      });
    }

    // 3. Lançamentos previstos vencidos
    if (overduePlanned.length > 2) {
      pushIfNew({
        id: `overdue_entries:${t}`,
        title: `Revisar ${overduePlanned.length} lançamentos atrasados`,
        notes: 'Dê baixa nos que já foram pagos ou ajuste a data.',
        dueAt: null,
        repeat: 'none',
        kind: 'overdue_entry',
        link: '/lancamentos?status=planned',
      });
    } else {
      for (const tx of overduePlanned) {
        pushIfNew({
          id: `overdue_entry:${tx.id}`,
          title: `Conferir atrasado: ${tx.description}`,
          notes: `Previsto para ${tx.date.slice(8, 10)}/${tx.date.slice(5, 7)}.`,
          dueAt: null,
          repeat: 'none',
          kind: 'overdue_entry',
          link: '/lancamentos?status=planned',
        });
      }
    }

    // 4. Contas sem conferência há mais de 15 dias
    for (const acc of accountRows) {
      const refDate = acc.lastReconciledAt ?? acc.initialDate;
      if (diffDays(refDate, t) > 15) {
        pushIfNew({
          id: `stale_account:${acc.id}`,
          title: `Conferir saldo ${acc.name}`,
          notes: `Última conferência em ${refDate.slice(8, 10)}/${refDate.slice(5, 7)}.`,
          dueAt: null,
          repeat: 'none',
          kind: 'stale_account',
          link: '/contas',
        });
      }
    }

    return { items: suggestions };
  });

  app.post('/api/reminders', { preHandler: requireUser }, async (request, reply) => {
    const body = reminderBodySchema.parse(request.body ?? {});
    const [row] = await db
      .insert(reminders)
      .values({
        userId: currentUser(request).id,
        title: body.title,
        notes: body.notes ?? null,
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
        repeat: body.repeat,
      })
      .returning();
    if (!row) throw new Error('falha ao criar lembrete');
    return reply.code(201).send(toDto(row));
  });

  /** Soft-delete de todos os lembretes/itens concluídos do usuário. */
  app.delete('/api/reminders/done', { preHandler: requireUser }, async (request) => {
    const user = currentUser(request);
    const updated = await db
      .update(reminders)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(reminders.userId, user.id),
          isNull(reminders.deletedAt),
          isNotNull(reminders.doneAt),
        ),
      )
      .returning({ id: reminders.id });
    return { deleted: updated.length };
  });

  /** Editar; `done: true` conclui (com repetição, avança para o próximo horário). */
  app.patch('/api/reminders/:id', { preHandler: requireUser }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const body = updateReminderBodySchema.parse(request.body ?? {});
    const current = await find(currentUser(request).id, id);
    const repeat = body.repeat ?? current.repeat;
    const due =
      body.dueAt !== undefined ? (body.dueAt ? new Date(body.dueAt) : null) : current.dueAt;
    let set: Partial<typeof reminders.$inferInsert> = { dueAt: due, repeat };
    if (body.title !== undefined) set.title = body.title;
    if (body.notes !== undefined) set.notes = body.notes;
    const done = body.done;
    if (done === true) {
      const next = due ? nextReminderAt(due.toISOString(), repeat) : null;
      set = next ? { ...set, dueAt: new Date(next), doneAt: null } : { ...set, doneAt: new Date() };
    } else if (done === false) {
      set = { ...set, doneAt: null };
    }
    const [row] = await db.update(reminders).set(set).where(eq(reminders.id, id)).returning();
    if (!row) throw new Error('falha ao atualizar lembrete');
    return toDto(row);
  });

  app.delete('/api/reminders/:id', { preHandler: requireUser }, async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    await find(currentUser(request).id, id);
    await db.update(reminders).set({ deletedAt: new Date() }).where(eq(reminders.id, id));
    return reply.code(204).send();
  });
}

/**
 * Cria a notificação dos lembretes que chegaram no horário (uma por `due_at`); o envio
 * por push vem em seguida (`sendPending`).
 */
export async function notifyDueReminders(db: Db, now: Date = new Date()): Promise<number> {
  const due = await db
    .select()
    .from(reminders)
    .where(
      and(
        isNull(reminders.deletedAt),
        isNull(reminders.doneAt),
        isNotNull(reminders.dueAt),
        lte(reminders.dueAt, now),
        or(isNull(reminders.notifiedFor), sql`${reminders.notifiedFor} <> ${reminders.dueAt}`),
      ),
    );
  let created = 0;
  for (const r of due) {
    const inserted = await db
      .insert(notifications)
      .values({
        userId: r.userId,
        type: 'reminder',
        title: r.title,
        body: r.notes ?? 'Lembrete',
        url: '/lembretes',
        entityType: 'reminder',
        entityId: r.id,
        dedupeKey: `${r.userId}:reminder:${r.id}:${r.dueAt?.toISOString()}`,
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    created += inserted.length;
    await db.update(reminders).set({ notifiedFor: r.dueAt }).where(eq(reminders.id, r.id));
  }
  return created;
}
