/**
 * Mascaramento de dados pessoais antes de enviar descrições bancárias ao modelo de IA local.
 * Remove CPF, CNPJ, e-mails, telefones, números de conta/agência longos e nomes próprios informados.
 */
const CPF_RE = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
const CNPJ_RE = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;
const CARD_RE = /\b(?:\d{4}[\s-]?){3}\d{4}\b/g;
const UUID_PIX_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE = /(?:\+?55\s?)?(?:\(?\d{2}\)?[\s-]?)?9?\d{4}[\s-]?\d{4}\b/g;
const LONG_DIGITS_RE = /\b\d{7,}\b/g;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface RedactOptions {
  selfNames?: readonly string[];
  cpfFragments?: readonly string[];
}

export function maskSensitiveText(text: string, opts: RedactOptions = {}): string {
  let out = text
    .replace(UUID_PIX_RE, '[CHAVE_PIX]')
    .replace(CARD_RE, '[CARTAO]')
    .replace(CNPJ_RE, '[CNPJ]')
    .replace(CPF_RE, '[CPF]')
    .replace(EMAIL_RE, '[EMAIL]')
    .replace(PHONE_RE, '[TELEFONE]');

  for (const name of opts.selfNames ?? []) {
    const trimmed = name.trim();
    if (trimmed.length >= 4) {
      out = out.replace(new RegExp(escapeRegExp(trimmed), 'gi'), '[TITULAR]');
    }
  }

  for (const frag of opts.cpfFragments ?? []) {
    const digits = frag.replace(/\D/g, '');
    if (digits.length >= 6) {
      const pattern = digits.split('').join('[.\\-\\s]?');
      out = out.replace(new RegExp(pattern, 'g'), '[CPF]');
    }
  }

  out = out.replace(LONG_DIGITS_RE, '[DOC]');

  return out.replace(/\s+/g, ' ').trim();
}
