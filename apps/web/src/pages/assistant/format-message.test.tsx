// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FormattedMessage } from './format-message';

afterEach(cleanup);

describe('FormattedMessage', () => {
  it('renders headings, bold text, bullet lists, numbered lists and inline code safely', () => {
    const content = [
      '### Resumo do mês',
      'Seu saldo atual é **R$ 1.200,00** (*confirmado*).',
      '',
      '- **Entradas:** R$ 3.000,00',
      '- **Saídas:** R$ 1.800,00',
      '',
      '1. Revise a fatura',
      '2. Use `Orçamentos`',
      '<script>alert(1)</script>',
    ].join('\n');

    render(<FormattedMessage content={content} />);

    expect(screen.getByRole('heading', { name: 'Resumo do mês' })).toBeTruthy();
    expect(screen.getByText('R$ 1.200,00').tagName).toBe('STRONG');
    expect(screen.getByText('confirmado').tagName).toBe('EM');
    expect(screen.getByText('Orçamentos').tagName).toBe('CODE');
    expect(screen.getByText('Revise a fatura')).toBeTruthy();
    // Conteúdo HTML bruto aparece escapado como texto, nunca executado.
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy();
  });
});
