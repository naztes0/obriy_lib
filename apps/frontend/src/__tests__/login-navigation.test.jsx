import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import LoginPage from '../pages/LoginPage.jsx';

vi.mock('../auth/AuthContext.jsx', () => ({ useAuth: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function renderLogin() {
  render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from: '/classes' } }]}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/books" element={<p>Каталог відкрито</p>} />
      <Route path="/classes" element={<p>Класи відкрито</p>} />
    </Routes>
  </MemoryRouter>);
}

it('після входу відкриває каталог, а не маршрут попереднього користувача', async () => {
  const login = vi.fn().mockResolvedValue(undefined);
  useAuth.mockReturnValue({ staff: null, login });
  renderLogin();
  fireEvent.change(screen.getByLabelText(/^Логін/), { target: { value: 'librarian' } });
  fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: 'secret123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Увійти' }));
  expect(await screen.findByText('Каталог відкрито')).toBeTruthy();
  expect(screen.queryByText('Класи відкрито')).toBeNull();
});

it('вже активний сеанс також не використовує стару адресу', async () => {
  useAuth.mockReturnValue({ staff: { role: 'librarian' }, login: vi.fn() });
  renderLogin();
  expect(await screen.findByText('Каталог відкрито')).toBeTruthy();
});
