import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { extractText, extractTextItems } from 'unpdf';

const execFileAsync = promisify(execFile);

function decodePdfBase64(base64: string): Buffer {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  return Buffer.from(clean, 'base64');
}

/**
 * Extrai texto de um PDF reconstruindo linhas por coordenada Y/X (separa colunas coladas
 * como `07/11/2026JUROS483,63D`) com fallback para `extractText` simples.
 */
export async function extractPdfTextFromBase64(base64: string): Promise<string> {
  const buf = decodePdfBase64(base64);
  if (buf.length === 0) return '';

  try {
    const { items } = await extractTextItems(new Uint8Array(buf));
    const pageLines: string[] = [];
    for (const pageItems of items) {
      if (!Array.isArray(pageItems) || pageItems.length === 0) continue;
      const buckets = new Map<number, { x: number; str: string }[]>();
      for (const it of pageItems) {
        const str = it.str?.trim();
        if (!str) continue;
        const yBucket = Math.round(it.y / 3);
        const list = buckets.get(yBucket);
        if (list) list.push({ x: it.x, str });
        else buckets.set(yBucket, [{ x: it.x, str }]);
      }
      const sortedYs = [...buckets.keys()].sort((a, b) => b - a);
      for (const y of sortedYs) {
        const row = buckets.get(y);
        if (!row) continue;
        row.sort((a, b) => a.x - b.x);
        const line = row
          .map((r) => r.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (line) pageLines.push(line);
      }
    }
    const reconstructed = pageLines.join('\n').trim();
    if (reconstructed.length > 0) return reconstructed;
  } catch {
    // Cai para o extrator padrão abaixo.
  }

  const { text } = await extractText(new Uint8Array(buf), { mergePages: true });
  return typeof text === 'string' ? text : '';
}

/**
 * Renderiza até `maxPages` páginas de um PDF em PNG (300 DPI) e roda OCR local em português
 * (`tesseract -l por --psm 6`). Muito mais rápido (~0,5s) e preciso para extratos em imagem
 * da Caixa do que enviar a página inteira para visão do LLM.
 */
export async function extractPdfTextViaOcr(base64: string, maxPages = 4): Promise<string> {
  const buf = decodePdfBase64(base64);
  if (buf.length === 0) return '';
  let dir = '';
  try {
    dir = await mkdtemp(join(tmpdir(), 'finapp-ocr-'));
    const pdfPath = join(dir, 'input.pdf');
    const outPrefix = join(dir, 'page');
    await writeFile(pdfPath, buf);
    await execFileAsync(
      'pdftoppm',
      ['-png', '-r', '300', '-f', '1', '-l', String(maxPages), pdfPath, outPrefix],
      { timeout: 15000 },
    );
    const files = (await readdir(dir)).filter((f) => /\.png$/i.test(f)).sort();
    const chunks: string[] = [];
    for (const f of files.slice(0, maxPages)) {
      const { stdout } = await execFileAsync(
        'tesseract',
        [join(dir, f), 'stdout', '-l', 'por', '--psm', '6'],
        { timeout: 15000 },
      );
      if (stdout.trim()) chunks.push(stdout.trim());
    }
    return chunks.join('\n').trim();
  } catch {
    return '';
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Renderiza até `maxPages` páginas de um PDF em imagem (JPEG base64) usando `pdftoppm`,
 * permitindo que PDFs sem camada de texto (ex.: comprovantes/extratos da Caixa) sejam lidos
 * pela visão local. Se `pdftoppm` não estiver disponível, retorna `[]`.
 */
export async function renderPdfPagesToJpegBase64(base64: string, maxPages = 3): Promise<string[]> {
  const buf = decodePdfBase64(base64);
  if (buf.length === 0) return [];
  let dir = '';
  try {
    dir = await mkdtemp(join(tmpdir(), 'finapp-pdf-'));
    const pdfPath = join(dir, 'input.pdf');
    const outPrefix = join(dir, 'page');
    await writeFile(pdfPath, buf);
    await execFileAsync(
      'pdftoppm',
      [
        '-jpeg',
        '-jpegopt',
        'quality=80',
        '-scale-to',
        '1800',
        '-f',
        '1',
        '-l',
        String(maxPages),
        pdfPath,
        outPrefix,
      ],
      { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 },
    );
    const files = (await readdir(dir)).filter((f) => /\.jpe?g$/i.test(f)).sort();
    const images: string[] = [];
    for (const f of files.slice(0, maxPages)) {
      const imgBuf = await readFile(join(dir, f));
      if (imgBuf.length > 0) images.push(imgBuf.toString('base64'));
    }
    return images;
  } catch {
    return [];
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
