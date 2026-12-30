// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SelectMenu } from './SelectMenu';

afterEach(cleanup);

describe('SelectMenu portal (21.2)', () => {
  it('renders panel in document.body, selects option and closes on Escape or outside click', () => {
    const onChange = vi.fn();
    const { container } = render(
      <SelectMenu
        ariaLabel="Escolha uma conta"
        value="a"
        onChange={onChange}
        options={[
          { value: 'a', label: 'Nubank' },
          { value: 'b', label: 'Mercado Pago' },
        ]}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Escolha uma conta' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Escolha uma conta' });
    expect(dialog.parentElement).toBe(document.body);
    expect(container.contains(dialog)).toBe(false);

    // Clicar em opção dentro do portal seleciona sem fechar antes do onClick.
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Mercado Pago' }));
    fireEvent.click(screen.getByRole('option', { name: 'Mercado Pago' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('dialog')).toBeNull();

    // Fecha com Escape.
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // Fecha com clique fora.
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
