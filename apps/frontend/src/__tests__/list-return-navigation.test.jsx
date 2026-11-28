import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import BooksPage from '../pages/BooksPage.jsx';
import ReadersPage from '../pages/ReadersPage.jsx';
import api from '../api/client.js';

vi.mock('../api/client.js', () => ({ default: { get: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function Detail({ listPath }) {
  const location = useLocation();
  return <Link to={location.state?.returnTo ?? listPath}>Повернутися до списку</Link>;
}

it('повертається до каталогу з тими самими фільтрами й сторінкою', async () => {
  api.get.mockResolvedValue({
    data: [{ id: '7', title: 'Алгебра', authors: [{ name: 'Автор' }], publisher: 'Ліцей',
      publicationYear: 2024, isTextbook: false, isArchived: true, availableCopies: 0, totalCopies: 1 }],
    meta: { page: 2, totalPages: 2, totalItems: 26 },
  });
  render(<MemoryRouter initialEntries={['/books?title=Алг&archived=archived&page=2']}><Routes>
    <Route path="/books" element={<BooksPage />} />
    <Route path="/books/:bookId" element={<Detail listPath="/books" />} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('link', { name: 'Алгебра' }));
  fireEvent.click(screen.getByRole('link', { name: 'Повернутися до списку' }));
  expect(screen.getByLabelText('Назва').value).toBe('Алг');
  expect(screen.getByLabelText('Архів').value).toBe('archived');
  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/v1/books', expect.objectContaining({
    title: 'Алг', archived: 'archived', page: 2,
  })));
});

it('повертається до читачів із пошуком, архівом і сторінкою', async () => {
  api.get.mockResolvedValue({
    data: [{ id: '4', fullName: 'Іваненко Іван', ticketNumber: 'T-4', category: 'student',
      schoolClass: { id: '1', name: '7-А' }, ticketExpiresOn: '2027-06-30', isBlocked: false, isArchived: true }],
    meta: { page: 2, totalPages: 2, totalItems: 26 },
  });
  render(<MemoryRouter initialEntries={['/readers?q=Іван&archived=archived&page=2']}><Routes>
    <Route path="/readers" element={<ReadersPage />} />
    <Route path="/readers/:readerId" element={<Detail listPath="/readers" />} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('link', { name: 'Іваненко Іван' }));
  fireEvent.click(screen.getByRole('link', { name: 'Повернутися до списку' }));
  expect(screen.getByLabelText('Пошук читача').value).toBe('Іван');
  expect(screen.getByRole('tab', { name: /Архівні/ }).getAttribute('aria-selected')).toBe('true');
  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/v1/readers', expect.objectContaining({
    q: 'Іван', archived: 'archived', page: 2,
  })));
});
