import { extractText } from 'unpdf';

/**
 * Extrai texto de um PDF enviado em base64 (gratuito, open-source, compatível com bundle CJS).
 */
export async function extractPdfTextFromBase64(base64: string): Promise<string> {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const buf = Buffer.from(clean, 'base64');
  if (buf.length === 0) return '';
  const { text } = await extractText(new Uint8Array(buf), { mergePages: true });
  return typeof text === 'string' ? text : '';
}
