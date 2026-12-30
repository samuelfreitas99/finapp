import {
  aggregateAccountBalances,
  endOfMonth,
  type AccountBalance,
  type AccountPocketSummary,
} from '@finapp/core';
import {
  accountBalanceQuerySchema,
  createAccountBodySchema,
  listAccountsQuerySchema,
  spaceItemParamsSchema,
  updateAccountBodySchema,
  type Account,
  type AccountBalanceResponse,
} from '@finapp/shared';
import { and, asc, eq, isNull, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { accounts, spaceMembers, transactions } from '../../db/schema';
import { badRequest, conflict } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { balancesFor, findAccount, type AccountRow } from './service';

function toAccount(
  row: AccountRow,
  balance: AccountBalance,
  forecastDate: string,
  pocket: AccountPocketSummary = { reservedBalance: 0, totalBalance: balance.current },
): Account {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    initialBalance: row.initialBalance,
    initialDate: row.initialDate,
    color: row.color,
    icon: row.icon,
    includeInTotals: row.includeInTotals,
    ownerUserId: row.ownerUserId,
    bankCode: row.bankCode,
    accountHint: row.accountHint,
    lastReconciledAt: row.lastReconciledAt,
    lastReconciledBalance: row.lastReconciledBalance,
    parentAccountId: row.parentAccountId,
    passThrough: row.passThrough,
    isReserve: row.isReserve,
    archived: row.archivedAt !== null,
    balance: balance.current,
    reservedBalance: pocket.reservedBalance,
    totalBalance: pocket.totalBalance,
    forecastBalance: balance.forecast,
    forecastDate,
  };
}

/** Contas: CRUD e saldo. @see docs/api.md › Cadastros, RN 1 */
export function accountRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
  const assertMember = async (spaceId: string, userId: string | null | undefined) => {
    if (!userId) return;
    const [member] = await db
      .select({ userId: spaceMembers.userId })
      .from(spaceMembers)
      .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
    if (!member) throw badRequest('invalid_owner', 'O dono da conta precisa ser membro do espaço.');
  };

  const assertParent = async (
    spaceId: string,
    parentId: string,
    selfId?: string,
  ): Promise<AccountRow> => {
    if (selfId && parentId === selfId) {
      throw badRequest('invalid_parent', 'Uma conta não pode ser caixinha dela mesma.');
    }
    const parent = await findAccount(db, spaceId, parentId);
    if (parent.archivedAt) {
      throw badRequest('invalid_parent', 'A conta principal está arquivada.');
    }
    if (parent.parentAccountId !== null) {
      throw badRequest(
        'invalid_parent',
        'Só é possível criar caixinhas diretamente dentro de uma conta principal (um nível).',
      );
    }
    if (selfId) {
      const [child] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            eq(accounts.spaceId, spaceId),
            eq(accounts.parentAccountId, selfId),
            isNull(accounts.deletedAt),
          ),
        )
        .limit(1);
      if (child) {
        throw conflict(
          'account_has_pockets',
          'Esta conta já tem caixinhas: não pode virar caixinha de outra.',
        );
      }
    }
    return parent;
  };

  const withBalance = async (spaceId: string, row: AccountRow) => {
    const t = today();
    const forecastDate = endOfMonth(t);
    const children =
      row.parentAccountId === null
        ? await db
            .select()
            .from(accounts)
            .where(
              and(
                eq(accounts.spaceId, spaceId),
                eq(accounts.parentAccountId, row.id),
                isNull(accounts.deletedAt),
                isNull(accounts.archivedAt),
              ),
            )
        : [];
    const all = [row, ...children];
    const balances = await balancesFor(db, spaceId, all, t, forecastDate);
    const balance = balances.get(row.id);
    if (!balance) throw new Error('saldo não calculado');
    const agg = aggregateAccountBalances(
      all.map((a) => ({
        id: a.id,
        parentAccountId: a.parentAccountId,
        balance: balances.get(a.id)?.current ?? 0,
        archived: a.archivedAt !== null,
      })),
    );
    return toAccount(row, balance, forecastDate, agg.get(row.id));
  };

  app.get('/accounts', async (request) => {
    const spaceId = spaceIdOf(request);
    const query = listAccountsQuerySchema.parse(request.query);
    const rows = await db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.spaceId, spaceId),
          isNull(accounts.deletedAt),
          query.includeArchived ? undefined : isNull(accounts.archivedAt),
        ),
      )
      .orderBy(asc(accounts.createdAt));
    const t = today();
    const forecastDate = query.forecastDate ?? endOfMonth(t);
    const balances = await balancesFor(db, spaceId, rows, t, forecastDate);
    const agg = aggregateAccountBalances(
      rows.map((r) => ({
        id: r.id,
        parentAccountId: r.parentAccountId,
        balance: balances.get(r.id)?.current ?? 0,
        archived: r.archivedAt !== null,
      })),
    );
    return {
      items: rows.map((r) =>
        toAccount(
          r,
          balances.get(r.id) ?? { current: 0, forecast: 0 },
          forecastDate,
          agg.get(r.id),
        ),
      ),
    };
  });

  app.get('/accounts/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    return withBalance(spaceId, await findAccount(db, spaceId, id));
  });

  app.get('/accounts/:id/balance', async (request): Promise<AccountBalanceResponse> => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const { date } = accountBalanceQuerySchema.parse(request.query);
    const row = await findAccount(db, spaceId, id);
    const t = today();
    const target = date ?? t;
    const balance = (await balancesFor(db, spaceId, [row], t, target)).get(row.id);
    if (!balance) throw new Error('saldo não calculado');
    return {
      accountId: row.id,
      today: t,
      current: balance.current,
      date: target,
      forecast: balance.forecast,
    };
  });

  app.post('/accounts', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const user = currentUser(request);
    const body = createAccountBodySchema.parse(request.body ?? {});
    await assertMember(spaceId, body.ownerUserId);
    const parent = body.parentAccountId ? await assertParent(spaceId, body.parentAccountId) : null;
    const includeInTotals = parent ? parent.includeInTotals : body.includeInTotals;
    // Invariantes de papel único da conta (23.1):
    // - caixinha herda `includeInTotals` da mãe, é sempre reserva e nunca de passagem;
    // - conta fora do resumo (`includeInTotals = false`) não é reserva nem de passagem;
    // - conta de reserva não é de passagem.
    const isReserve = parent
      ? true
      : includeInTotals
        ? (body.isReserve ?? (body.type === 'savings' || body.type === 'investment'))
        : false;
    const passThrough = !parent && includeInTotals && !isReserve ? body.passThrough : false;
    const [row] = await db
      .insert(accounts)
      .values({
        spaceId,
        createdBy: user.id,
        name: body.name,
        type: body.type,
        initialBalance: body.initialBalance,
        initialDate: body.initialDate,
        color: body.color ?? parent?.color ?? null,
        icon: body.icon ?? null,
        includeInTotals,
        ownerUserId: body.ownerUserId ?? null,
        bankCode: body.bankCode || null,
        accountHint: body.accountHint || null,
        parentAccountId: parent ? parent.id : null,
        passThrough,
        isReserve,
      })
      .returning();
    if (!row) throw new Error('falha ao criar conta');
    return reply.code(201).send(await withBalance(spaceId, row));
  });

  app.patch('/accounts/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = updateAccountBodySchema.parse(request.body ?? {});
    const current = await findAccount(db, spaceId, id);
    if (body.ownerUserId !== undefined) await assertMember(spaceId, body.ownerUserId);
    if (body.initialDate !== undefined && body.initialDate > current.initialDate) {
      const [earlier] = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, id),
            isNull(transactions.deletedAt),
            lt(transactions.date, body.initialDate),
          ),
        )
        .limit(1);
      if (earlier) {
        throw conflict(
          'transactions_before_initial_date',
          'Há lançamentos antes da nova data do saldo inicial.',
        );
      }
    }
    const { archived, ...fields } = body;
    let inheritedTotals: boolean | undefined;
    const nextParentId =
      fields.parentAccountId !== undefined ? fields.parentAccountId : current.parentAccountId;
    if (fields.parentAccountId !== undefined && fields.parentAccountId !== null) {
      const parent = await assertParent(spaceId, fields.parentAccountId, id);
      inheritedTotals = parent.includeInTotals;
    } else if (nextParentId !== null && fields.includeInTotals !== undefined) {
      const parent = await findAccount(db, spaceId, nextParentId);
      if (fields.includeInTotals !== parent.includeInTotals) {
        throw badRequest(
          'pocket_inherits_totals',
          'A caixinha herda "somar no saldo total" da conta principal.',
        );
      }
    }
    const nextIncludeInTotals =
      inheritedTotals !== undefined
        ? inheritedTotals
        : fields.includeInTotals !== undefined
          ? fields.includeInTotals
          : current.includeInTotals;
    const nextIsReserve =
      nextParentId !== null
        ? true
        : nextIncludeInTotals
          ? fields.isReserve !== undefined
            ? fields.isReserve
            : current.isReserve
          : false;
    const nextPassThrough =
      nextParentId === null && nextIncludeInTotals && !nextIsReserve
        ? fields.passThrough !== undefined
          ? fields.passThrough
          : current.passThrough
        : false;
    const row = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(accounts)
        .set({
          ...fields,
          includeInTotals: nextIncludeInTotals,
          isReserve: nextIsReserve,
          passThrough: nextPassThrough,
          ...(archived === undefined
            ? {}
            : { archivedAt: archived ? (current.archivedAt ?? new Date()) : null }),
        })
        .where(eq(accounts.id, id))
        .returning();
      if (!updated) throw new Error('falha ao atualizar conta');
      // Conta-mãe propagando `include_in_totals` para suas caixinhas (13.1).
      if (updated.parentAccountId === null && fields.includeInTotals !== undefined) {
        await tx
          .update(accounts)
          .set({ includeInTotals: updated.includeInTotals })
          .where(
            and(
              eq(accounts.spaceId, spaceId),
              eq(accounts.parentAccountId, updated.id),
              isNull(accounts.deletedAt),
            ),
          );
      }
      return updated;
    });
    return withBalance(spaceId, row);
  });

  app.delete('/accounts/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    await findAccount(db, spaceId, id);
    const [child] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(
          eq(accounts.spaceId, spaceId),
          eq(accounts.parentAccountId, id),
          isNull(accounts.deletedAt),
        ),
      )
      .limit(1);
    if (child) {
      throw conflict(
        'account_has_pockets',
        'Esta conta tem caixinhas: exclua ou desvincule as caixinhas primeiro.',
      );
    }
    const [used] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.accountId, id), isNull(transactions.deletedAt)))
      .limit(1);
    if (used) {
      throw conflict(
        'account_has_transactions',
        'A conta tem lançamentos: arquive em vez de excluir.',
      );
    }
    await db.update(accounts).set({ deletedAt: new Date() }).where(eq(accounts.id, id));
    return reply.code(204).send();
  });
}
