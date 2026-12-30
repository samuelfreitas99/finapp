import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import { todayIn, type ISODate } from '@finapp/core';
import type { AiStatus, HealthResponse } from '@finapp/shared';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { ZodError } from 'zod';
import { createNoneAiProvider, type AiProvider } from './ai';
import type { Auth } from './auth/auth';
import type { Db } from './db/client';
import { ApiError } from './http/errors';
import { createRateLimiter } from './http/rate-limit';
import { accountRoutes } from './modules/accounts/routes';
import { cardRoutes } from './modules/cards/routes';
import { categoryRoutes } from './modules/categories/routes';
import { dashboardRoutes } from './modules/dashboard/routes';
import { debtRoutes } from './modules/debts/routes';
import { installmentRoutes } from './modules/installments/routes';
import { projectionRoutes } from './modules/projection/routes';
import { recurrenceRoutes } from './modules/recurrences/routes';
import { spaceScoped } from './modules/spaces/scope';
import { transactionRoutes } from './modules/transactions/routes';
import { inviteRoutes } from './modules/invites/routes';
import { meRoutes } from './modules/me/routes';
import { coupleRoutes } from './modules/couple/routes';
import { auditRoutes } from './modules/audit/routes';
import { catchUpRoutes } from './modules/catchup/routes';
import { commitmentRoutes } from './modules/commitments/routes';
import { exportRoutes } from './modules/export/routes';
import { importRoutes } from './modules/import/routes';
import { insightRoutes } from './modules/insights/routes';
import { quickEntryRoutes } from './modules/quick-entry/routes';
import { assistantRoutes } from './modules/assistant/routes';
import { aiMemoryRoutes } from './modules/ai-memory/routes';
import { attachmentRoutes } from './modules/attachments/routes';
import { reportRoutes } from './modules/reports/routes';
import { goalRoutes } from './modules/goals/routes';
import { budgetRoutes } from './modules/budgets/routes';
import { rachaRoutes } from './modules/racha/routes';
import { spaceRoutes } from './modules/spaces/routes';
import { reminderRoutes } from './modules/notifications/reminders';
import { notificationRoutes } from './modules/notifications/routes';
import type { AiImportJobPayload } from './jobs/ai-import';
import type { PushSender } from './modules/notifications/push';
import { registerAuth, requireUser } from './plugins/auth';

export interface AppOptions {
  /** Pasta com o build do front (apps/web/dist). Se existir, é servida em `/`. */
  webDist?: string | undefined;
  logger?: FastifyServerOptions['logger'];
  /** Banco e autenticação. Sem eles, só a rota de saúde e o front (útil em testes). */
  db?: Db;
  auth?: Auth;
  appUrl?: string;
  /** O "esqueci a senha" manda e-mail (SMTP configurado)? */
  passwordResetEmail?: boolean;
  /** Domínios antigos: qualquer pedido para eles vira 301 para o mesmo caminho em `appUrl`. */
  redirectHosts?: string[];
  /** Envio de Web Push (null = desligado). */
  push?: PushSender | null;
  /** Provedor de IA local opcional (padrão: `none`). */
  ai?: AiProvider;
  /** Fila assíncrona para sugestões de IA na importação (pg-boss em produção). */
  enqueueAiImport?: (payload: AiImportJobPayload) => Promise<void>;
  /** "Hoje" (YYYY-MM-DD, America/Sao_Paulo). Injetável nos testes. */
  today?: () => ISODate;
  /** Ativa rate limit nas rotas custosas de IA (padrão: true). */
  rateLimitAi?: boolean;
}

export function buildApp({
  webDist,
  logger = false,
  db,
  auth,
  appUrl = 'http://localhost:5174',
  today = () => todayIn(),
  push = null,
  ai = createNoneAiProvider(),
  enqueueAiImport,
  redirectHosts = [],
  passwordResetEmail = false,
  rateLimitAi = true,
}: AppOptions = {}) {
  const app = Fastify({ logger, trustProxy: true });
  const assistantLimiter = createRateLimiter({ max: 20, windowMs: 60_000 });
  const heavyVisionLimiter = createRateLimiter({ max: 10, windowMs: 60_000 });

  // Headers de segurança HTTP (CSP compatível com o PWA e fontes locais).
  app.addHook('onSend', async (_request, reply, payload) => {
    const defaults: Record<string, string> = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    };
    for (const [header, value] of Object.entries(defaults)) {
      if (!reply.hasHeader(header)) reply.header(header, value);
    }
    return payload;
  });

  // Troca de domínio: o endereço antigo continua no túnel e manda para o novo.
  if (redirectHosts.length) {
    const target = appUrl.replace(/\/$/, '');
    app.addHook('onRequest', async (request, reply) => {
      const host = request.hostname.split(':')[0]?.toLowerCase() ?? '';
      if (redirectHosts.includes(host)) return reply.redirect(`${target}${request.url}`, 301);
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: { code: 'validation_error', message: 'Dados inválidos.', details: error.issues },
      });
    }
    request.log.error(error);
    const { statusCode, message } = error as { statusCode?: number; message?: string };
    const status = statusCode ?? 500;
    return reply.code(status).send({
      error:
        status >= 500
          ? { code: 'internal_error', message: 'Erro interno.' }
          : { code: 'request_error', message: message ?? 'Requisição inválida.' },
    });
  });

  app.get('/api/health', { logLevel: 'silent' }, async (): Promise<HealthResponse> => {
    return { status: 'ok', time: new Date().toISOString() };
  });

  /** O que a tela de login pode oferecer (público). */
  app.get('/api/auth-features', async () => ({ passwordResetEmail }));

  if (db && auth) {
    registerAuth(app, auth, appUrl);
    app.get('/api/ai/status', { preHandler: requireUser }, async (): Promise<AiStatus> => {
      const enabled = ai.isEnabled();
      return {
        enabled,
        provider: ai.provider,
        model: ai.model,
        available: enabled ? await ai.health() : false,
      };
    });
    meRoutes(app, db, auth);
    inviteRoutes(app, db);
    notificationRoutes(app, db, push);
    reminderRoutes(app, db);
    spaceRoutes(app, db, today);
    rachaRoutes(app, db, today);
    spaceScoped(app, db, (scoped) => {
      if (rateLimitAi) {
        scoped.addHook('preHandler', async (request, reply) => {
          const user = request.user;
          if (!user || request.method !== 'POST') return;
          const path = request.url.split('?')[0] ?? '';
          let limiter = null;
          if (path.endsWith('/assistant/ask') || path.endsWith('/assistant/ask-stream')) {
            limiter = assistantLimiter;
          } else if (path.endsWith('/quick-entry/parse-image')) {
            limiter = heavyVisionLimiter;
          } else if (path.endsWith('/import/preview')) {
            const fmt = (request.body as { format?: unknown } | undefined)?.format;
            if (fmt === 'pdf' || fmt === 'image') limiter = heavyVisionLimiter;
          }
          if (!limiter) return;
          const res = limiter.check(user.id);
          if (!res.allowed) {
            reply.header('Retry-After', String(res.retryAfterSeconds));
            return reply.code(429).send({
              error: {
                code: 'rate_limited',
                message: 'Muitas solicitações para o assistente. Aguarde alguns segundos.',
              },
            });
          }
        });
      }
      const ctx = {
        db,
        today,
        ai,
        ...(enqueueAiImport ? { enqueueAiImport } : {}),
      };
      accountRoutes(scoped, ctx);
      categoryRoutes(scoped, ctx);
      transactionRoutes(scoped, ctx);
      dashboardRoutes(scoped, ctx);
      cardRoutes(scoped, ctx);
      installmentRoutes(scoped, ctx);
      recurrenceRoutes(scoped, ctx);
      projectionRoutes(scoped, ctx);
      debtRoutes(scoped, ctx);
      budgetRoutes(scoped, ctx);
      goalRoutes(scoped, ctx);
      reportRoutes(scoped, ctx);
      attachmentRoutes(scoped, ctx);
      importRoutes(scoped, ctx);
      insightRoutes(scoped, ctx);
      quickEntryRoutes(scoped, ctx);
      assistantRoutes(scoped, ctx);
      aiMemoryRoutes(scoped, ctx);
      catchUpRoutes(scoped, ctx);
      commitmentRoutes(scoped, ctx);
      exportRoutes(scoped, ctx);
      auditRoutes(scoped, ctx);
      coupleRoutes(scoped, ctx);
    });
  }

  const serveWeb = webDist !== undefined && existsSync(webDist);
  if (serveWeb) {
    app.register(fastifyStatic, { root: webDist, wildcard: false });
  }

  app.setNotFoundHandler((request, reply) => {
    if (serveWeb && request.method === 'GET' && !request.url.startsWith('/api')) {
      // SPA: rotas do front caem no index.html.
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: { code: 'not_found', message: 'Rota não encontrada' } });
  });

  return app;
}
