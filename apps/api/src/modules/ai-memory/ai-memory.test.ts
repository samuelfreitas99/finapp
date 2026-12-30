import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';
import { loadUserMemories, recordLearnedMemory } from './service';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('AI individual memory API (18.1)', () => {
  let drop: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTempDb>>['db'];
  let app: ReturnType<typeof buildApp>;
  let cookieA: string;
  let userAId: string;
  let cookieB: string;
  let userBId: string;
  let sharedSpaceId: string;

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    db = temp.db;
    const auth = createAuth({
      db: temp.db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-29' });

    const signup = async (email: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: { origin: appUrl },
        payload: {
          name: email.split('@')[0],
          email,
          password: 'senha-forte-1',
          inviteCode: await createAdminInvite(temp.url),
        },
      });
      const raw = res.headers['set-cookie'];
      const cookie = (Array.isArray(raw) ? raw : [String(raw)])
        .map((c) => c.split(';')[0])
        .join('; ');
      const me = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json();
      return { cookie, userId: me.user.id as string };
    };
    const a = await signup('mem-a@ex.com');
    const b = await signup('mem-b@ex.com');
    cookieA = a.cookie;
    userAId = a.userId;
    cookieB = b.cookie;
    userBId = b.userId;

    // Cria espaço compartilhado entre A e B para provar isolamento individual.
    const sp = (
      await app.inject({
        method: 'POST',
        url: '/api/spaces',
        headers: { cookie: cookieA, origin: appUrl },
        payload: { name: 'Casa Compartilhada' },
      })
    ).json();
    sharedSpaceId = sp.id;
    const inv = (
      await app.inject({
        method: 'POST',
        url: '/api/invites',
        headers: { cookie: cookieA, origin: appUrl },
        payload: { spaceId: sharedSpaceId },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/api/invites/accept',
      headers: { cookie: cookieB, origin: appUrl },
      payload: { code: inv.code },
    });
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('isolates memories per user even inside the same shared space', async () => {
    const createA = await app.inject({
      method: 'POST',
      url: `/api/spaces/${sharedSpaceId}/ai/memories`,
      headers: { cookie: cookieA, origin: appUrl },
      payload: { kind: 'preference', content: 'Prefiro respostas bem curtas.' },
    });
    expect(createA.statusCode).toBe(201);
    const memA = createA.json();

    const listB = (
      await app.inject({
        method: 'GET',
        url: `/api/spaces/${sharedSpaceId}/ai/memories`,
        headers: { cookie: cookieB },
      })
    ).json();
    expect(listB.items).toHaveLength(0);

    const patchB = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${sharedSpaceId}/ai/memories/${memA.id}`,
      headers: { cookie: cookieB, origin: appUrl },
      payload: { active: false },
    });
    expect(patchB.statusCode).toBe(404);

    const delB = await app.inject({
      method: 'DELETE',
      url: `/api/spaces/${sharedSpaceId}/ai/memories/${memA.id}`,
      headers: { cookie: cookieB, origin: appUrl },
    });
    expect(delB.statusCode).toBe(404);

    expect(await loadUserMemories(db, sharedSpaceId, userAId)).toEqual([
      'Prefiro respostas bem curtas.',
    ]);
    expect(await loadUserMemories(db, sharedSpaceId, userBId)).toEqual([]);
  });

  it('deduplicates learned memories and masks sensitive data', async () => {
    await recordLearnedMemory(
      db,
      sharedSpaceId,
      userBId,
      'Pix 123.456.789-01 costuma ser reembolso',
      'rule_note',
    );
    await recordLearnedMemory(
      db,
      sharedSpaceId,
      userBId,
      'Pix 123.456.789-01 costuma ser reembolso',
      'rule_note',
    );
    const mems = await loadUserMemories(db, sharedSpaceId, userBId);
    expect(mems).toHaveLength(1);
    expect(mems[0]).not.toContain('123.456.789-01');
  });

  it('rotates oldest learned memory (LRU) at 50 cap without removing user memories (20.3)', async () => {
    const userMemRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${sharedSpaceId}/ai/memories`,
      headers: { cookie: cookieB, origin: appUrl },
      payload: { kind: 'preference', content: 'Preferência manual permanente do usuário.' },
    });
    expect(userMemRes.statusCode).toBe(201);

    for (let i = 0; i < 50; i++) {
      await recordLearnedMemory(
        db,
        sharedSpaceId,
        userBId,
        `Hábito automático aprendido número ${i}.`,
        'habit',
      );
    }

    const mems = await loadUserMemories(db, sharedSpaceId, userBId, 60);
    expect(mems).toHaveLength(50);
    expect(mems).toContain('Preferência manual permanente do usuário.');
    expect(mems).toContain('Hábito automático aprendido número 49.');
  });
});
