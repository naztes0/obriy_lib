import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import pg from 'pg';
import { createApp } from '../src/app.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString || new URL(connectionString).pathname !== '/obriy_lib_test') {
  throw new Error('TEST_DATABASE_URL must point to obriy_lib_test');
}

execFileSync(process.execPath, ['--env-file=../../.env', 'scripts/seed-lab5.js'], {
  cwd: new URL('../', import.meta.url), stdio: 'pipe',
});
const pool = new pg.Pool({ connectionString });
const server = createServer(createApp({ pool }));
const passed = [];
let baseUrl;

async function request(method, path, { cookie, body, key } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = response.headers.get('content-type') ?? '';
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0],
    contentType, data: contentType.includes('application/json') ? await response.json() : await response.arrayBuffer() };
}

async function check(id, method, path, options, status, code) {
  const response = await request(method, path, options);
  assert.equal(response.status, status, `${id}: HTTP ${response.status}; ${JSON.stringify(response.data).slice(0, 250)}`);
  if (code) assert.equal(response.data.error?.code, code, id);
  passed.push(id);
  return response.data.data;
}

async function resetAndLogin() {
  execFileSync(process.execPath, ['--env-file=../../.env', 'scripts/seed-lab5.js'], {
    cwd: new URL('../', import.meta.url), stdio: 'pipe',
  });
  const credentials = { password: 'Lab5-only-2026!' };
  const librarian = await request('POST', '/api/v1/auth/login', {
    body: { ...credentials, login: 'lab5librarian' },
  });
  const manager = await request('POST', '/api/v1/auth/login', {
    body: { ...credentials, login: 'lab5manager' },
  });
  assert.equal(librarian.status, 200);
  assert.equal(manager.status, 200);
  return { librarian: librarian.cookie, manager: manager.cookie };
}

function addDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const librarianLogin = await request('POST', '/api/v1/auth/login', {
    body: { login: 'lab5librarian', password: 'Lab5-only-2026!' },
  });
  assert.equal(librarianLogin.status, 200);
  const librarian = librarianLogin.cookie;
  const managerLogin = await request('POST', '/api/v1/auth/login', {
    body: { login: 'lab5manager', password: 'Lab5-only-2026!' },
  });
  assert.equal(managerLogin.status, 200);
  const manager = managerLogin.cookie;
  passed.push('G01-library-login', 'G01-manager-login');

  const titleMatches = await check('G02-title', 'GET', '/api/v1/books?title=%D0%9A%D0%BE%D0%B1%D0%B7%D0%B0%D1%80', { cookie: librarian }, 200);
  assert.ok(titleMatches.some(({ title }) => title.includes('Кобзар')));
  const authorMatches = await check('G02-author', 'GET', '/api/v1/books?author=%D0%A8%D0%B5%D0%B2%D1%87%D0%B5%D0%BD%D0%BA%D0%BE', { cookie: librarian }, 200);
  assert.ok(authorMatches.some(({ title }) => title.includes('Кобзар')));
  const combinedMatches = await check('G02-combined', 'GET', '/api/v1/books?title=%D0%9A%D0%BE%D0%B1%D0%B7%D0%B0%D1%80&author=%D0%A8%D0%B5%D0%B2%D1%87%D0%B5%D0%BD%D0%BA%D0%BE', { cookie: librarian }, 200);
  assert.ok(combinedMatches.some(({ title }) => title.includes('Кобзар')));
  await check('G02-book-detail', 'GET', '/api/v1/books/1', { cookie: librarian }, 200);
  await check('G02-invalid-filter', 'GET', '/api/v1/books?isTextbook=maybe', { cookie: librarian }, 400, 'INVALID_QUERY');

  const book = await check('G03-create', 'POST', '/api/v1/books', { cookie: librarian, body: {
    title: 'Тестове видання G03', authors: ['Автор G03'], publisher: 'Тестове видавництво',
    publicationYear: 2026, isTextbook: false,
  } }, 201);
  assert.equal(book.title, 'Тестове видання G03');
  const changedBook = await check('G03-edit', 'PATCH', `/api/v1/books/${book.id}`, {
    cookie: librarian, body: { publisher: 'Оновлене видавництво' },
  }, 200);
  assert.equal(changedBook.publisher, 'Оновлене видавництво');
  const isbnBook = await check('G03-isbn', 'POST', '/api/v1/books', { cookie: librarian, body: {
    title: 'Видання з ISBN G03', authors: ['Автор ISBN'], publisher: 'Тестове видавництво',
    publicationYear: 2026, isbn: '9780306406157', isTextbook: false,
  } }, 201);
  assert.equal(isbnBook.isbn, '9780306406157');
  await check('G03-duplicate-isbn', 'POST', '/api/v1/books', { cookie: librarian, body: {
    title: 'Дублікат ISBN G03', authors: ['Другий автор'], publisher: 'Тестове видавництво',
    publicationYear: 2026, isbn: '9780306406157', isTextbook: false,
  } }, 409, 'ISBN_ALREADY_EXISTS');
  const authorsBook = await check('G04-two-authors', 'POST', '/api/v1/books', { cookie: librarian, body: {
    title: 'Два автори G04', authors: ['Перший Автор', 'Другий Автор'],
    publisher: 'Тестове видавництво', publicationYear: 2026,
  } }, 201);
  assert.deepEqual(authorsBook.authors.map(({ name }) => name), ['Перший Автор', 'Другий Автор']);
  const threeAuthorsBook = await check('G04-three-authors', 'POST', '/api/v1/books', { cookie: librarian, body: {
    title: 'Три автори G04', authors: ['Перший Автор', 'Другий Автор', 'Третій Автор'],
    publisher: 'Тестове видавництво', publicationYear: 2026,
  } }, 201);
  assert.equal(threeAuthorsBook.authors.length, 3);
  const reordered = await check('G04-reorder', 'PATCH', `/api/v1/books/${authorsBook.id}`, {
    cookie: librarian, body: { authors: ['Другий Автор', 'Перший Автор'] },
  }, 200);
  assert.deepEqual(reordered.authors.map(({ name }) => name), ['Другий Автор', 'Перший Автор']);
  await check('G04-no-authors', 'POST', '/api/v1/books', { cookie: librarian, body: {
    title: 'Без автора', authors: [], publisher: 'Тестове', publicationYear: 2026,
  } }, 400, 'VALIDATION_ERROR');

  const copy = await check('G05-create', 'POST', '/api/v1/books/1/copies', {
    cookie: librarian, body: { inventoryNumber: 'LAB5-C10', condition: 'good' },
  }, 201);
  assert.equal(copy.inventoryNumber, 'LAB5-C10');
  const wornCopy = await check('G05-worn', 'POST', '/api/v1/books/1/copies', {
    cookie: librarian, body: { inventoryNumber: 'LAB5-C11', condition: 'worn', defectDescription: 'Потерта обкладинка' },
  }, 201);
  assert.equal(wornCopy.condition, 'worn');
  const unavailableCopy = await check('G05-temporary-unavailable', 'PATCH', `/api/v1/copies/${copy.id}/temporary-unavailability`, {
    cookie: librarian, body: { isTemporarilyUnavailable: true, reason: 'Інвентаризація' },
  }, 200);
  assert.equal(unavailableCopy.isTemporarilyUnavailable, true);
  const movedCopy = await check('G05-change-book', 'PATCH', '/api/v1/copies/1/book', {
    cookie: librarian, key: 'lab5-g05-book-change',
    body: { version: '1', bookId: '3', reason: 'Виправлення прив’язки', confirmBookChange: true },
  }, 200);
  assert.equal(movedCopy.bookId, '3');
  await check('G05-duplicate', 'POST', '/api/v1/books/1/copies', {
    cookie: librarian, body: { inventoryNumber: 'LAB5-C01', condition: 'good' },
  }, 409, 'INVENTORY_NUMBER_EXISTS');

  const employee = await check('G06-employee', 'POST', '/api/v1/readers', { cookie: librarian, body: {
    fullName: 'Працівник Ліцею G06', category: 'employee', phone: '+380501234567',
    ticketType: 'existing', ticketNumber: 'LAB5-EMP-G06',
  } }, 201);
  assert.equal(employee.category, 'employee');
  const editedReader = await check('G06-edit-phone', 'PATCH', '/api/v1/readers/1', {
    cookie: librarian, body: { phone: '+380502222222' },
  }, 200);
  assert.equal(editedReader.phone, '+380502222222');
  const student = await check('G06-electronic-student', 'POST', '/api/v1/readers', { cookie: librarian, body: {
    fullName: 'Учень Електронний G06', category: 'student', classId: '1',
    phone: '+380501234567', ticketType: 'electronic', ticketExpiresOn: '2027-06-30',
  } }, 201);
  const ticket = await request('GET', `/api/v1/readers/${student.id}/ticket.pdf`, { cookie: librarian });
  assert.equal(ticket.status, 200);
  assert.match(ticket.contentType, /application\/pdf/);
  passed.push('G06-ticket-pdf');
  await check('G06-duplicate-ticket', 'POST', '/api/v1/readers', { cookie: librarian, body: {
    fullName: 'Другий Працівник G06', category: 'employee', phone: '+380501234567',
    ticketType: 'existing', ticketNumber: 'LAB5-001',
  } }, 409, 'TICKET_NUMBER_EXISTS');
  const ticketCorrection = await check('G06-ticket-number-correction', 'PATCH', '/api/v1/readers/1', {
    cookie: manager, body: { ticketNumber: 'LAB5-CORRECTED', confirmTicketNumberChange: true,
      reason: 'Виправлення помилки в номері' },
  }, 200);
  assert.equal(ticketCorrection.ticketNumber, 'LAB5-CORRECTED');

  await check('G13-reader-history', 'GET', '/api/v1/readers/1/history', { cookie: librarian }, 200);
  await check('G13-copy-history', 'GET', '/api/v1/copies/5/history', { cookie: librarian }, 200);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const boundaryHistory = await check('G13-date-boundary', 'GET', `/api/v1/readers/1/history?dateFrom=${today}&dateTo=${today}`,
    { cookie: librarian }, 200);
  assert.ok(boundaryHistory.length > 0);
  await check('G13-invalid-period', 'GET', '/api/v1/readers/1/history?dateFrom=2026-12-31&dateTo=2026-01-01',
    { cookie: librarian }, 400, 'INVALID_QUERY');

  await check('G17-fund', 'GET', '/api/v1/reports/fund', { cookie: librarian }, 200);
  await check('G17-current-loans', 'GET', '/api/v1/reports/current-loans', { cookie: librarian }, 200);
  await check('G17-overdue-loans', 'GET', '/api/v1/reports/overdue-loans', { cookie: librarian }, 200);
  for (const report of ['unresolved-losses', 'blocks', 'damaged-copies', 'reader-activity']) {
    await check(`G17-${report}`, 'GET', `/api/v1/reports/${report}`, { cookie: librarian }, 200);
  }
  await check('G17-period-filter', 'GET', '/api/v1/reports/current-loans?dateFrom=2026-01-01&dateTo=2026-12-31',
    { cookie: librarian }, 200);
  await check('G17-invalid-period', 'GET', '/api/v1/reports/fund?dateFrom=2026-12-31&dateTo=2026-01-01',
    { cookie: librarian }, 400, 'INVALID_QUERY');

  await check('G18-list', 'GET', '/api/v1/staff', { cookie: manager }, 200);
  const staff = await check('G18-create', 'POST', '/api/v1/staff', { cookie: manager, body: {
    login: 'lab5newworker', displayName: 'Новий бібліотекар', password: 'safe-password-2026',
  } }, 201);
  await check('G18-reset-password', 'PATCH', `/api/v1/staff/${staff.id}/password`, {
    cookie: manager, body: { newPassword: 'new-safe-password-2026' },
  }, 200);
  const deactivated = await check('G18-deactivate', 'PATCH', `/api/v1/staff/${staff.id}/activity`, {
    cookie: manager, body: { isActive: false },
  }, 200);
  assert.equal(deactivated.isActive, false);
  await check('G18-forbidden', 'GET', '/api/v1/staff', { cookie: librarian }, 403, 'ACCESS_DENIED');

  await check('G19-list', 'GET', '/api/v1/school-classes', { cookie: manager }, 200);
  const schoolClass = await check('G19-create', 'POST', '/api/v1/school-classes', {
    cookie: manager, body: { name: '7-Г' },
  }, 201);
  await check('G19-rename', 'PATCH', `/api/v1/school-classes/${schoolClass.id}`, {
    cookie: manager, body: { name: '7-Д' },
  }, 200);
  await check('G19-delete-unused', 'POST', `/api/v1/school-classes/${schoolClass.id}/delete`, {
    cookie: manager, body: { confirm: true },
  }, 200);
  await check('G19-delete-used', 'POST', '/api/v1/school-classes/1/delete', {
    cookie: manager, body: { confirm: true },
  }, 409, 'CLASS_IN_USE');
  await check('G19-forbidden', 'POST', '/api/v1/school-classes', {
    cookie: librarian, body: { name: '7-Е' },
  }, 403, 'ACCESS_DENIED');

  for (const [condition, description] of [
    ['good', null], ['worn', 'Потерта обкладинка'], ['damaged', 'Відсутня сторінка'],
  ]) {
    const auth = await resetAndLogin();
    const loan = await check(`G07-${condition}-lookup`, 'GET', '/api/v1/loans/1', { cookie: auth.librarian }, 200);
    const returned = await check(`G07-${condition}`, 'POST', '/api/v1/loans/1/return', {
      cookie: auth.librarian, key: `lab5-g07-${condition}`,
      body: { version: loan.version, condition, defectDescription: description },
    }, 200);
    assert.equal(returned.status, 'returned');
    assert.equal(returned.returnCondition, condition);
  }
  {
    const auth = await resetAndLogin();
    await check('G07-no-defect-description', 'POST', '/api/v1/loans/1/return', {
      cookie: auth.librarian, key: 'lab5-g07-invalid', body: { version: '1', condition: 'damaged' },
    }, 400, 'VALIDATION_ERROR');
    const loan = await check('G07-still-open', 'GET', '/api/v1/loans/1', { cookie: auth.librarian }, 200);
    assert.equal(loan.status, 'issued');
  }

  for (const days of [1, 15, 30]) {
    const auth = await resetAndLogin();
    const loan = await check(`G12-${days}-lookup`, 'GET', '/api/v1/loans/1', { cookie: auth.librarian }, 200);
    const newDueDate = addDays(loan.currentDueDate, days);
    const extended = await check(`G12-plus-${days}`, 'POST', '/api/v1/loans/1/extend', {
      cookie: auth.librarian, key: `lab5-g12-${days}`,
      body: { version: loan.version, newDueDate, reason: 'Потрібно для навчання' },
    }, 200);
    assert.equal(extended.currentDueDate, newDueDate);
    if (days === 15) {
      await check('G12-second-extension', 'POST', '/api/v1/loans/1/extend', {
        cookie: auth.librarian, key: 'lab5-g12-again',
        body: { version: extended.version, newDueDate: addDays(newDueDate, 1), reason: 'Повтор' },
      }, 409, 'LOAN_ALREADY_EXTENDED');
    }
  }

  {
    const auth = await resetAndLogin();
    const loan = await check('G08-loan-lookup', 'GET', '/api/v1/loans/1', { cookie: auth.librarian }, 200);
    const lost = await check('G08-loss', 'POST', '/api/v1/loans/1/loss', {
      cookie: auth.librarian, key: 'lab5-g08-loss',
      body: { version: loan.version, comment: 'Читач повідомив про втрату' },
    }, 200);
    assert.equal(lost.status, 'lost');
    await check('G08-librarian-cannot-compensate', 'POST', '/api/v1/loans/1/compensate', {
      cookie: auth.librarian, key: 'lab5-g08-forbidden',
      body: { version: lost.version, comment: 'Відшкодовано' },
    }, 403, 'ACCESS_DENIED');
    const compensated = await check('G08-compensate', 'POST', '/api/v1/loans/1/compensate', {
      cookie: auth.manager, key: 'lab5-g08-compensate',
      body: { version: lost.version, comment: 'Відшкодовано' },
    }, 200);
    assert.equal(compensated.status, 'compensated');
    await check('G08-audit', 'GET', '/api/v1/loans/1/audit', { cookie: auth.manager }, 200);
  }

  {
    const auth = await resetAndLogin();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dueDate = addDays(today, 9);
    const one = { classId: '1', dueDate, items: [{ readerId: '1', copyId: '10' }] };
    const previewOne = await check('G11-preview-one', 'POST', '/api/v1/textbook-issue-batches/preview', {
      cookie: auth.librarian, body: one,
    }, 200);
    assert.equal(previewOne.canConfirm, true);
    const two = { ...one, items: [...one.items, { readerId: '2', copyId: '11' }] };
    const previewTwo = await check('G11-preview-two', 'POST', '/api/v1/textbook-issue-batches/preview', {
      cookie: auth.librarian, body: two,
    }, 200);
    assert.equal(previewTwo.canConfirm, true);
    const batch = await check('G11-confirm-two', 'POST', '/api/v1/textbook-issue-batches', {
      cookie: auth.librarian, key: 'lab5-g11-two', body: two,
    }, 201);
    assert.equal(batch.issueCount, 2);
    await check('G11-empty', 'POST', '/api/v1/textbook-issue-batches/preview', {
      cookie: auth.librarian, body: { ...one, items: [] },
    }, 400, 'VALIDATION_ERROR');
    const blockedPreview = await check('G11-blocked-reader', 'POST', '/api/v1/textbook-issue-batches/preview', {
      cookie: auth.librarian, body: { ...one, items: [{ readerId: '7', copyId: '12' }] },
    }, 200);
    assert.equal(blockedPreview.canConfirm, false);
  }

  {
    const auth = await resetAndLogin();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dueDate = addDays(today, 9);
    await pool.query('INSERT INTO readers (created_at) SELECT now() FROM generate_series(1, 498)');
    await pool.query(`INSERT INTO reader_personal_data
      (reader_id, full_name, category, class_id, phone, ticket_number, ticket_type, ticket_expires_on)
      SELECT id, 'Тестовий Учень ' || id, 'student', 1, '+380501234567',
        'LAB5-X' || id, 'existing', $1 FROM readers WHERE id > 8`, [addDays(today, 365)]);
    await pool.query(`INSERT INTO book_copies (book_id, inventory_number, condition)
      SELECT 2, 'LAB5-B' || n, 'good' FROM generate_series(1, 498) AS n`);
    const readerRows = await pool.query('SELECT reader_id FROM reader_personal_data WHERE reader_id > 8 ORDER BY reader_id');
    const copyRows = await pool.query('SELECT id FROM book_copies WHERE id > 12 ORDER BY id');
    const items = [{ readerId: '1', copyId: '10' }, { readerId: '2', copyId: '11' },
      ...readerRows.rows.map((row, index) => ({ readerId: String(row.reader_id), copyId: String(copyRows.rows[index].id) }))];
    assert.equal(items.length, 500);
    const input = { classId: '1', dueDate, items };
    const preview = await check('G11-preview-500', 'POST', '/api/v1/textbook-issue-batches/preview', {
      cookie: auth.librarian, body: input,
    }, 200);
    assert.equal(preview.canConfirm, true);
    const batch = await check('G11-confirm-500', 'POST', '/api/v1/textbook-issue-batches', {
      cookie: auth.librarian, key: 'lab5-g11-500', body: input,
    }, 201);
    assert.equal(batch.issueCount, 500);
    await check('G11-too-many-501', 'POST', '/api/v1/textbook-issue-batches/preview', {
      cookie: auth.librarian, body: { ...input, items: [...items, items[0]] },
    }, 400, 'VALIDATION_ERROR');
  }

  {
    const auth = await resetAndLogin();
    const book = await check('G14-book-lookup', 'GET', '/api/v1/books/3', { cookie: auth.librarian }, 200);
    const archived = await check('G14-book-archive', 'POST', '/api/v1/books/3/archive', {
      cookie: auth.librarian, key: 'lab5-g14-archive',
      body: { version: book.version, reason: 'Архівування тестового видання', confirmArchive: true },
    }, 200);
    assert.equal(archived.isArchived, true);
    const restored = await check('G14-book-restore', 'POST', '/api/v1/books/3/restore', {
      cookie: auth.manager, key: 'lab5-g14-restore',
      body: { version: archived.version, confirmRestore: true },
    }, 200);
    assert.equal(restored.isArchived, false);
    const openBook = await check('G14-open-book-lookup', 'GET', '/api/v1/books/1', { cookie: auth.librarian }, 200);
    await check('G14-open-loan-reject', 'POST', '/api/v1/books/1/archive', {
      cookie: auth.librarian, key: 'lab5-g14-open',
      body: { version: openBook.version, reason: 'Спроба архівації', confirmArchive: true },
    }, 422, 'BOOK_HAS_OPEN_LOANS');
  }
  {
    const auth = await resetAndLogin();
    const reader = await check('G14-reader-lookup', 'GET', '/api/v1/readers/5', { cookie: auth.librarian }, 200);
    const archived = await check('G14-reader-archive', 'POST', '/api/v1/readers/5/archive', {
      cookie: auth.librarian, key: 'lab5-g14-reader-archive',
      body: { version: reader.version, reason: 'Картка більше не використовується' },
    }, 200);
    assert.equal(archived.isArchived, true);
    const restored = await check('G14-reader-restore', 'POST', '/api/v1/readers/5/restore', {
      cookie: auth.manager, key: 'lab5-g14-reader-restore', body: { version: archived.version },
    }, 200);
    assert.equal(restored.isArchived, false);
    const book = await check('G14-copy-book-lookup', 'GET', '/api/v1/books/1', { cookie: auth.librarian }, 200);
    const copy = book.copies.find((item) => item.inventoryNumber === 'LAB5-C01');
    const archivedCopy = await check('G14-copy-archive', 'POST', `/api/v1/copies/${copy.id}/archive`, {
      cookie: auth.librarian, key: 'lab5-g14-copy-archive',
      body: { version: copy.version, reason: 'Архівування для перевірки', confirmArchive: true },
    }, 200);
    assert.equal(archivedCopy.isArchived, true);
    const restoredCopy = await check('G14-copy-restore', 'POST', `/api/v1/copies/${copy.id}/restore`, {
      cookie: auth.manager, key: 'lab5-g14-copy-restore',
      body: { version: archivedCopy.version, confirmRestore: true },
    }, 200);
    assert.equal(restoredCopy.isArchived, false);
  }

  {
    const auth = await resetAndLogin();
    const book = await check('G15-book-lookup', 'GET', '/api/v1/books/1', { cookie: auth.librarian }, 200);
    const freshCopy = book.copies.find((item) => item.inventoryNumber === 'LAB5-C01');
    await check('G15-copy-delete', 'POST', `/api/v1/copies/${freshCopy.id}/delete`, {
      cookie: auth.librarian, key: 'lab5-g15-copy',
      body: { version: freshCopy.version, confirmDelete: true },
    }, 200);
    const unusedBook = await check('G15-unused-book-lookup', 'GET', '/api/v1/books/3', { cookie: auth.librarian }, 200);
    await check('G15-book-delete', 'POST', '/api/v1/books/3/delete', {
      cookie: auth.librarian, key: 'lab5-g15-book',
      body: { version: unusedBook.version, confirmDelete: true },
    }, 200);
    const usedCopy = book.copies.find((item) => item.inventoryNumber === 'LAB5-C05');
    await check('G15-history-reject', 'POST', `/api/v1/copies/${usedCopy.id}/delete`, {
      cookie: auth.librarian, key: 'lab5-g15-used',
      body: { version: usedCopy.version, confirmDelete: true },
    }, 422, 'COPY_HAS_LOAN_HISTORY');
  }
  {
    const auth = await resetAndLogin();
    await check('G15-settle-loss', 'POST', '/api/v1/copies/6/settle-loss', {
      cookie: auth.manager, key: 'lab5-g15-settle',
      body: { version: '1', reason: 'Втрату врегульовано', confirm: true },
    }, 200);
    const versionRow = await pool.query('SELECT version FROM book_copies WHERE id = 6');
    const writtenOff = await check('G15-write-off', 'POST', '/api/v1/copies/6/write-off', {
      cookie: auth.manager, key: 'lab5-g15-writeoff',
      body: { version: String(versionRow.rows[0].version), reason: 'Списання після врегулювання',
        confirmReportImpact: true },
    }, 200);
    assert.equal(writtenOff.writtenOff, true);
  }

  {
    const auth = await resetAndLogin();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const overdueDate = addDays(today, -8);
    await pool.query('UPDATE loans SET initial_due_date = $1, current_due_date = $1 WHERE id = 1', [overdueDate]);
    const block = await check('G16-confirm-block', 'POST', '/api/v1/readers/1/blocks', {
      cookie: auth.librarian, key: 'lab5-g16-block',
      body: { sourceLoanId: '1', reasonCode: 'overdue' },
    }, 201);
    assert.equal(block.status, 'active');
    await check('G16-duplicate-block', 'POST', '/api/v1/readers/1/blocks', {
      cookie: auth.manager, key: 'lab5-g16-duplicate',
      body: { sourceLoanId: '1', reasonCode: 'overdue' },
    }, 409, 'READER_ALREADY_BLOCKED');
    const withRequest = await check('G16-unblock-request', 'POST', `/api/v1/reader-blocks/${block.id}/unblock-requests`, {
      cookie: auth.librarian, key: 'lab5-g16-request', body: { comment: 'Підставу перевірено' },
    }, 201);
    const pending = withRequest.unblockRequests.find((item) => item.decision === 'pending');
    assert.ok(pending);
    const decided = await check('G16-manager-decision', 'POST', `/api/v1/reader-unblock-requests/${pending.id}/decision`, {
      cookie: auth.manager, key: 'lab5-g16-decision',
      body: { version: pending.version, decision: 'rejected', comment: 'Строк блокування триває' },
    }, 200);
    assert.equal(decided.unblockRequests.find((item) => item.id === pending.id)?.decision, 'rejected');
  }
  {
    const auth = await resetAndLogin();
    const blocks = await check('G16-blocks-lookup', 'GET', '/api/v1/readers/7/blocks', { cookie: auth.manager }, 200);
    const active = blocks.find((item) => item.status === 'active');
    assert.ok(active);
    const annulled = await check('G16-annul', 'POST', `/api/v1/reader-blocks/${active.id}/annul`, {
      cookie: auth.manager, key: 'lab5-g16-annul',
      body: { version: active.version, reason: 'Помилкова підстава блокування' },
    }, 200);
    assert.equal(annulled.status, 'annulled');
  }

  {
    const auth = await resetAndLogin();
    const corrected = await check('G09-correct-status', 'POST', '/api/v1/loans/1/correct-status', {
      cookie: auth.manager, key: 'lab5-g09-status',
      body: { version: '1', status: 'returned', condition: 'good',
        comment: 'Виправлення помилково відкритої видачі', confirmCorrection: true },
    }, 200);
    assert.equal(corrected.status, 'returned');
  }
  {
    const auth = await resetAndLogin();
    const corrected = await check('G09-correct-participants', 'POST', '/api/v1/loans/1/correct-participants', {
      cookie: auth.manager, key: 'lab5-g09-participants',
      body: { version: '1', readerId: '5', reason: 'Указано іншого читача', confirm: true },
    }, 200);
    assert.equal(corrected.corrected, true);
    const loan = await check('G09-corrected-loan', 'GET', '/api/v1/loans/1', { cookie: auth.manager }, 200);
    assert.equal(loan.reader.id, '5');
  }
  {
    const auth = await resetAndLogin();
    const result = await check('G09-void', 'POST', '/api/v1/loans/1/void', {
      cookie: auth.manager, key: 'lab5-g09-void',
      body: { version: '1', reason: 'Фактичної передачі не було', confirm: true, confirmNoTransfer: true },
    }, 200);
    assert.equal(result.voided, true);
  }
  {
    const auth = await resetAndLogin();
    await check('G09-version-conflict', 'POST', '/api/v1/loans/1/correct-participants', {
      cookie: auth.manager, key: 'lab5-g09-version',
      body: { version: '99', readerId: '5', reason: 'Указано іншого читача', confirm: true },
    }, 409, 'VERSION_CONFLICT');
  }

  {
    const auth = await resetAndLogin();
    const corrected = await check('G10-correct-fund-loss', 'POST', '/api/v1/copies/6/correct-loss', {
      cookie: auth.manager, key: 'lab5-g10-correct',
      body: { version: '1', reason: 'Позначку внесено помилково', confirm: true },
    }, 200);
    assert.equal(corrected.corrected, true);
  }
  {
    const auth = await resetAndLogin();
    const settled = await check('G10-settle-fund-loss', 'POST', '/api/v1/copies/6/settle-loss', {
      cookie: auth.manager, key: 'lab5-g10-settle',
      body: { version: '1', reason: 'Втрату врегульовано', confirm: true },
    }, 200);
    assert.equal(settled.settled, true);
    const version = await pool.query('SELECT version FROM book_copies WHERE id = 6');
    const found = await check('G10-found-after-settlement', 'POST', '/api/v1/copies/6/found', {
      cookie: auth.manager, key: 'lab5-g10-found',
      body: { version: String(version.rows[0].version), reason: 'Примірник знайдено' },
    }, 200);
    assert.equal(found.isLost, false);
  }
  {
    const auth = await resetAndLogin();
    const renamed = await check('G10-correct-inventory', 'PATCH', '/api/v1/copies/1/inventory-number', {
      cookie: auth.manager, key: 'lab5-g10-inventory',
      body: { version: '1', inventoryNumber: 'LAB5-C10', reason: 'Виправлення номера', confirmNumberChange: true },
    }, 200);
    assert.equal(renamed.inventoryNumber, 'LAB5-C10');
    await check('G10-duplicate-inventory', 'PATCH', '/api/v1/copies/2/inventory-number', {
      cookie: auth.manager, key: 'lab5-g10-duplicate',
      body: { version: '1', inventoryNumber: 'LAB5-C10', reason: 'Спроба дубля', confirmNumberChange: true },
    }, 409, 'INVENTORY_NUMBER_EXISTS');
  }

  {
    const auth = await resetAndLogin();
    const reader = await check('G10-UC26-reader', 'GET', '/api/v1/readers/5', {
      cookie: auth.librarian,
    }, 200);
    const book = await check('G10-UC26-book', 'GET', '/api/v1/books/1', {
      cookie: auth.librarian,
    }, 200);
    const copy = book.copies.find((item) => item.inventoryNumber === 'LAB5-C01');
    assert.ok(copy);
    const loan = await check('G10-UC26-issue', 'POST', '/api/v1/loans', {
      cookie: auth.librarian, key: 'lab5-uc26-issue',
      body: { readerId: reader.id, copyId: copy.id,
        readerVersion: reader.version, copyVersion: copy.version },
    }, 201);
    const returned = await check('G10-UC26-return', 'POST', `/api/v1/loans/${loan.id}/return`, {
      cookie: auth.librarian, key: 'lab5-uc26-return',
      body: { version: loan.version, condition: 'good' },
    }, 200);
    assert.equal(returned.status, 'returned');
    const beforeAnonymization = await check('G10-UC26-before-anonymization', 'POST',
      `/api/v1/loans/${loan.id}/erroneous-return`, {
        cookie: auth.manager, key: 'lab5-uc26-too-early',
        body: { version: returned.version, comment: 'Примірник фактично відсутній',
          confirmCorrection: true },
      }, 422, 'READER_PERSONAL_DATA_PRESENT');
    assert.equal(beforeAnonymization, undefined);
    const currentReader = await check('G10-UC26-reader-after-return', 'GET',
      `/api/v1/readers/${reader.id}`, { cookie: auth.librarian }, 200);
    const yesterday = addDays(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv',
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), -1);
    const anonymized = await check('G10-UC26-anonymize', 'PATCH',
      `/api/v1/readers/${reader.id}/employment-end`, {
        cookie: auth.librarian,
        body: { version: currentReader.version, employmentEndedOn: yesterday },
      }, 200);
    assert.equal(anonymized.isAnonymized, true);
    const corrected = await check('G10-UC26-erroneous-return', 'POST',
      `/api/v1/loans/${loan.id}/erroneous-return`, {
        cookie: auth.manager, key: 'lab5-uc26-correction',
        body: { version: returned.version, comment: 'Примірник фактично відсутній',
          confirmCorrection: true },
      }, 200);
    assert.equal(corrected.isLost, true);
    const state = await pool.query(`SELECT l.status, bc.is_lost,
      r.personal_data_deleted_at IS NOT NULL AS anonymized,
      (SELECT count(*)::int FROM book_copy_events e
       WHERE e.loan_id = l.id AND e.kind = 'erroneous_return') AS correction_events
      FROM loans l JOIN book_copies bc ON bc.id = l.copy_id
      JOIN readers r ON r.id = l.reader_id WHERE l.id = $1`, [loan.id]);
    assert.deepEqual(state.rows[0], {
      status: 'returned', is_lost: true, anonymized: true, correction_events: 1,
    });
    passed.push('G10-UC26-persisted-state');
  }

  for (const id of passed) console.log(`${id}: passed`);
  console.log(`Passed ${passed.length} additional API checks for Lab 5 table 3.`);
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await pool.end();
}
