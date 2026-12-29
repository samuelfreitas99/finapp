import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiProvider } from '../../ai';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

/** Gera um PDF válido mínimo em memória com as linhas de texto fornecidas. */
function makeMinimalPdf(lines: string[]): string {
  const escaped = lines.map((l) => l.replace(/[()\\]/g, (c) => `\\${c}`));
  const textOps = [
    'BT',
    '/F1 10 Tf',
    '40 760 Td',
    '14 TL',
    ...escaped.map((l, i) => (i === 0 ? `(${l}) Tj` : `T* (${l}) Tj`)),
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(textOps, 'latin1')} >> stream\n${textOps}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${obj}\n`;
  }
  const xrefOffset = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'latin1').toString('base64');
}

describe.skipIf(!testDatabaseUrl)('PDF statement import API (15.8)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  let accountId: string;
  let aiEnabled = false;
  const extractSpy = vi.fn<AiProvider['extractPdfRows']>();
  const extractImageSpy = vi.fn<NonNullable<AiProvider['extractPdfImageRows']>>();

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    const auth = createAuth({
      db: temp.db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    const fakeAi: AiProvider = {
      provider: 'ollama',
      model: 'qwen3.5:4b',
      isEnabled: () => aiEnabled,
      health: async () => aiEnabled,
      suggestImportLines: async () => [],
      parseQuickEntry: async () => null,
      parseReceiptImage: async () => null,
      chatWithTools: async () => ({ content: '', toolCalls: [] }),
      extractPdfRows: extractSpy,
      extractPdfImageRows: extractImageSpy,
      summarizeInsights: async () => null,
    };
    app = buildApp({
      db: temp.db,
      auth,
      appUrl,
      today: () => '2026-12-20',
      ai: fakeAi,
      enqueueAiImport: async () => {},
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'pdf-imp@ex.com',
        password: 'senha-forte-1',
        inviteCode: await createAdminInvite(temp.url),
      },
    });
    const raw = res.headers['set-cookie'];
    cookie = (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(';')[0]).join('; ');
    spaceId = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json()
      .activeSpaceId;
    accountId = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceId}/accounts`,
        headers: { cookie, origin: appUrl },
        payload: {
          name: 'Nubank',
          type: 'checking',
          initialBalance: 100000,
          initialDate: '2026-12-01',
        },
      })
    ).json().id;
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('parses standard Brazilian PDF text deterministically without calling AI', async () => {
    aiEnabled = true;
    extractSpy.mockClear();
    const pdfB64 = makeMinimalPdf([
      'EXTRATO CONTA CORRENTE',
      '05/12/2026 SALARIO EMPRESA +R$ 4.500,00',
      '10/12/2026 MERCADO CENTRAL -R$ 150,90',
    ]);
    const res = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/import/preview`,
      headers: { cookie, origin: appUrl },
      payload: { accountId, format: 'pdf', content: pdfB64 },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.rows).toHaveLength(2);
    expect(data.rows[0].amount).toBe(450000);
    expect(data.rows[1].amount).toBe(15090);
    expect(extractSpy).not.toHaveBeenCalled();
  });

  it('uses AI fallback for unknown PDF layouts when enabled and returns 400 when disabled', async () => {
    const unknownB64 = makeMinimalPdf(['Extrato formato livre sem tabela padrao']);

    aiEnabled = false;
    const failRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/import/preview`,
      headers: { cookie, origin: appUrl },
      payload: { accountId, format: 'pdf', content: unknownB64 },
    });
    expect(failRes.statusCode).toBe(400);

    aiEnabled = true;
    extractSpy.mockResolvedValueOnce([
      { date: '2026-12-12', description: 'PADARIA CENTRAL', signedAmountCents: -2550 },
    ]);
    const okRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/import/preview`,
      headers: { cookie, origin: appUrl },
      payload: { accountId, format: 'pdf', content: unknownB64 },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().rows).toHaveLength(1);
    expect(okRes.json().rows[0].description).toBe('PADARIA CENTRAL');
    expect(extractSpy).toHaveBeenCalledTimes(1);
  });

  it('inverts Mercado Pago card invoice PDF lines as expenses and detects installments', async () => {
    aiEnabled = false;
    const card = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceId}/cards`,
        headers: { cookie, origin: appUrl },
        payload: {
          name: 'Mercado Pago',
          limitAmount: 300000,
          closingDay: 5,
          dueDay: 13,
        },
      })
    ).json();
    const mpPdf = makeMinimalPdf([
      'FATURA CARTAO MERCADO PAGO',
      'Total da fatura R$ 70,40',
      '15/11 MERCADOLIVRE*LOJA 2/6 R$ 45,90',
      '18/11 UBER*TRIP R$ 24,50',
    ]);
    const res = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/import/preview`,
      headers: { cookie, origin: appUrl },
      payload: {
        cardId: card.id,
        invoiceMonth: '2026-12',
        format: 'pdf',
        content: mpPdf,
        invert: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.rows).toHaveLength(2);
    expect(data.rows[0].type).toBe('expense');
    expect(data.rows[1].type).toBe('expense');
    expect(data.rows[0].classification?.kind).toBe('card_installment');
  });

  it('supports screenshot/image statement preview via local vision and rejects when AI is off', async () => {
    const fakeImg = Buffer.from('fake-jpeg-data').toString('base64');

    aiEnabled = false;
    const offRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/import/preview`,
      headers: { cookie, origin: appUrl },
      payload: { accountId, format: 'image', content: fakeImg },
    });
    expect(offRes.statusCode).toBe(400);
    expect(offRes.json().error.code).toBe('ai_disabled');

    aiEnabled = true;
    extractImageSpy.mockResolvedValueOnce([
      { date: '2026-12-10', description: 'DEB AUT HABITACAO', signedAmountCents: -48363 },
    ]);
    const okRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/import/preview`,
      headers: { cookie, origin: appUrl },
      payload: { accountId, format: 'image', content: fakeImg },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().rows).toHaveLength(1);
    expect(okRes.json().rows[0].description).toBe('DEB AUT HABITACAO');
    expect(okRes.json().rows[0].amount).toBe(48363);
    expect(okRes.json().rows[0].classification?.kind).toBe('debt_payment');
  });
});
