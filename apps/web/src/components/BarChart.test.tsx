// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BarChart } from './BarChart';

const ROWS = [
  { key: '2026-10', label: 'out', value: 12000 },
  { key: '2026-11', label: 'nov', value: 25000 },
];

beforeEach(() => {
  class ResizeObserverStub {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BarChart', () => {
  it('hides Y-axis labels when formatValue returns an empty string', () => {
    const { container } = render(
      <BarChart
        rows={ROWS}
        rowKey={(r) => r.key}
        rowLabel={(r) => r.label}
        series={[{ key: 'v', label: 'Valor', color: 'var(--series-1)', value: (r) => r.value }]}
        formatValue={() => ''}
        describe={(r) => <span>{r.label}</span>}
        summary="Resumo"
      />,
    );

    const ticks = [...container.querySelectorAll('.chart__tick')];
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.every((t) => t.textContent === '')).toBe(true);
  });

  it('toggles tooltip on click/tap, closes on outside pointerdown, and supports keyboard', () => {
    const onSelect = vi.fn();
    render(
      <BarChart
        rows={ROWS}
        rowKey={(r) => r.key}
        rowLabel={(r) => r.label}
        series={[{ key: 'v', label: 'Valor', color: 'var(--series-1)', value: (r) => r.value }]}
        formatValue={(v) => String(v)}
        describe={(r) => <span>Detalhe {r.label}</span>}
        onSelect={onSelect}
        summary="Resumo"
      />,
    );

    const oct = screen.getByRole('button', { name: 'out' });
    fireEvent.click(oct);
    expect(screen.getByRole('status').textContent).toBe('Detalhe out');
    expect(onSelect).toHaveBeenCalledWith('2026-10');

    // Fecha ao tocar/clicar fora.
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('status')).toBeNull();

    // Suporte a teclado.
    fireEvent.keyDown(oct, { key: 'Enter' });
    expect(screen.getByRole('status').textContent).toBe('Detalhe out');
    fireEvent.keyDown(oct, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('toggles tooltip off when clicking the same bar without onSelect', () => {
    render(
      <BarChart
        rows={ROWS}
        rowKey={(r) => r.key}
        rowLabel={(r) => r.label}
        series={[{ key: 'v', label: 'Valor', color: 'var(--series-1)', value: (r) => r.value }]}
        formatValue={(v) => String(v)}
        describe={(r) => <span>Detalhe {r.label}</span>}
        summary="Resumo"
      />,
    );

    const nov = screen.getByRole('button', { name: 'nov' });
    fireEvent.click(nov);
    expect(screen.getByRole('status').textContent).toBe('Detalhe nov');

    fireEvent.click(nov);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
