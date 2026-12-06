import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ReportsPage from '../pages/ReportsPage.jsx';
import api from '../api/client.js';

vi.mock('../api/client.js', () => ({ default: { get: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('не рендерить рядки попереднього звіту після перемикання на блокування', async () => {
  let resolveBlocks;
  const blocksResponse = new Promise((resolve) => { resolveBlocks = resolve; });
  const meta = { page: 1, totalPages: 1, totalItems: 1, summary: {} };
  api.get.mockImplementation((path) => {
    if (path === '/api/v1/school-classes') return Promise.resolve({ data: [] });
    if (path === '/api/v1/reports/fund') return Promise.resolve({
      data: [{ id: '1', book: { id: '1', title: 'Кобзар' }, copy: {
        inventoryNumber: 'INV-1', condition: 'good', availability: 'available',
      } }],
      meta,
    });
    if (path === '/api/v1/reports/blocks') return blocksResponse;
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<MemoryRouter><ReportsPage /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: 'Кобзар' })).toBeTruthy();

  fireEvent.click(screen.getByRole('tab', { name: 'Блокування' }));
  expect(screen.getByRole('status').textContent).toContain('Завантаження…');
  expect(screen.queryByRole('link', { name: 'Кобзар' })).toBeNull();

  await act(async () => {
    resolveBlocks({ data: [{
      id: '2', status: 'active', reasonCode: 'overdue', sourceLoanId: '3',
      confirmedAt: '2026-12-01T10:00:00Z', minimumUntil: '2026-12-31', isIndefinite: false,
      reader: { id: '4', fullName: 'Іваненко Іван', ticketNumber: 'T-4' },
      readerCategory: 'student', className: '8-А',
    }], meta });
  });
  expect(await screen.findByRole('link', { name: 'Іваненко Іван' })).toBeTruthy();
});
