import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import pg from 'pg';
import { createApp } from '../src/app.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required');
const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const server = createServer(createApp({ pool }));
let baseUrl;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (days) => {
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const results = [];

async function request(path, { body, cookie, key } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0],
    json: await response.json() };
}

async function check(name, expectedStatus, expectedCode, input, cookie, key, expectedLoanDelta = 0) {
  const before = Number((await pool.query('SELECT count(*)::int AS total FROM loans')).rows[0].total);
  const result = await request('/api/v1/loans', { body: input, cookie, key });
  const after = Number((await pool.query('SELECT count(*)::int AS total FROM loans')).rows[0].total);
  assert.equal(result.status, expectedStatus, `${name}: HTTP ${result.status}`);
  if (expectedCode) assert.equal(result.json.error?.code, expectedCode, name);
  assert.equal(after - before, expectedLoanDelta, `${name}: loan count`);
  results.push(`${name}: HTTP ${result.status}, видач +${after - before}`);
  return result;
}

try {
  const database = await pool.query('SELECT current_database() AS name');
  assert.equal(database.rows[0].name, 'obriy_lib_test');
  const initial = await pool.query('SELECT count(*)::int AS total FROM loans');
  assert.equal(initial.rows[0].total, 2, 'Run db:seed:lab5 before this check');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const wrongPassword = await request('/api/v1/auth/login', { body: { login: 'lab5librarian', password: 'wrong' } });
  assert.equal(wrongPassword.status, 401);
  results.push('G01: неправильний пароль → HTTP 401');
  const login = await request('/api/v1/auth/login', { body: { login: 'lab5librarian', password: 'Lab5-only-2026!' } });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  const cookie = login.cookie;
  results.push('G01: вхід бібліотекаря → HTTP 200');

  await check('F12a некоректний ID читача', 400, 'VALIDATION_ERROR',
    { readerId: 'abc', copyId: '1' }, cookie, 'lab5-api-invalid-reader');
  await check('F15b некоректний ID примірника', 400, 'VALIDATION_ERROR',
    { readerId: '1', copyId: 'abc' }, cookie, 'lab5-api-invalid-copy');
  await check('F31a некоректна версія читача', 400, 'VALIDATION_ERROR',
    { readerId: '1', copyId: '1', readerVersion: 'abc', copyVersion: '1' },
    cookie, 'lab5-api-invalid-reader-version');

  const ordinary = { readerId: '1', copyId: '1', readerVersion: '1', copyVersion: '1' };
  const created = await check('F02 базова видача', 201, null, ordinary, cookie, 'lab5-api-f02', 1);
  const repeated = await check('F33 повтор ключа', 201, null, ordinary, cookie, 'lab5-api-f02');
  assert.equal(repeated.json.data.id, created.json.data.id);
  const eventsBeforeNewKey = Number((await pool.query('SELECT count(*)::int AS total FROM loan_status_events')).rows[0].total);
  await check('F34 новий ключ для вже виданого примірника', 409, 'COPY_ALREADY_ON_LOAN',
    ordinary, cookie, 'lab5-api-f34');
  assert.equal(Number((await pool.query('SELECT count(*)::int AS total FROM loan_status_events')).rows[0].total), eventsBeforeNewKey);

  const eligibleCopy = { copyId: '2', copyVersion: '1' };
  for (const [name, readerId, code] of [
    ['F09 архівний читач', '6', 'READER_ARCHIVED'],
    ['F10 заблокований читач', '7', 'READER_BLOCKED'],
    ['F11 прострочений квиток', '4', 'READER_TICKET_EXPIRED'],
    ['F12 завершення роботи', '8', 'READER_EMPLOYMENT_ENDED'],
  ]) {
    await check(name, 422, code, { readerId, readerVersion: '1', ...eligibleCopy }, cookie, `lab5-api-${readerId}`);
  }
  for (const [name, copyId, code] of [
    ['F13 примірник видано', '5', 'COPY_ALREADY_ON_LOAN'],
    ['F14 тимчасово недоступний', '4', 'COPY_TEMPORARILY_UNAVAILABLE'],
    ['F15 втрачений примірник', '6', 'COPY_LOST'],
    ['F15a архівний примірник', '7', 'COPY_ARCHIVED'],
    ['F20 пошкоджений примірник', '3', 'COPY_CONDITION_UNAVAILABLE'],
  ]) {
    await check(name, code === 'COPY_ALREADY_ON_LOAN' ? 409 : 422, code,
      { readerId: '2', readerVersion: '1', copyId, copyVersion: '1' }, cookie, `lab5-api-copy-${copyId}`);
  }
  await check('F26a неіснуюча дата через API', 400, 'VALIDATION_ERROR',
    { readerId: '2', copyId: '10', dueDate: '2026-02-29' }, cookie, 'lab5-api-invalid-date');
  await check('F29 застаріла версія читача', 409, 'VERSION_CONFLICT',
    { readerId: '2', copyId: '10', readerVersion: '99', copyVersion: '1' }, cookie, 'lab5-api-reader-version');
  await check('F30 застаріла версія примірника', 409, 'VERSION_CONFLICT',
    { readerId: '2', copyId: '10', readerVersion: '1', copyVersion: '99' }, cookie, 'lab5-api-copy-version');

  const textbook = await check('F24 строк не довший за квиток', 201, null,
    { readerId: '2', copyId: '10', readerVersion: '1', copyVersion: '1', dueDate: addDays(365) },
    cookie, 'lab5-api-f24', 1);
  assert.equal(textbook.json.data.currentDueDate, addDays(10));

  const worn = await check('F17 зношений примірник', 201, null,
    { readerId: '5', copyId: '2', readerVersion: '1', copyVersion: '1' },
    cookie, 'lab5-api-f17', 1);
  assert.equal(worn.json.data.issueCondition, 'worn');
  assert.equal(worn.json.data.issueDefectDescription, 'Потерта обкладинка');
  assert.equal(worn.json.data.currentDueDate, addDays(30));

  await check('F25 дата в минулому', 422, 'INVALID_DUE_DATE',
    { readerId: '5', copyId: '11', readerVersion: '1', copyVersion: '1', dueDate: addDays(-1) },
    cookie, 'lab5-api-past-date');

  const beforeRace = Number((await pool.query('SELECT count(*)::int AS total FROM loans')).rows[0].total);
  const race = await Promise.all([
    request('/api/v1/loans', { body: { readerId: '1', copyId: '11', readerVersion: '1', copyVersion: '1' }, cookie, key: 'lab5-api-race-a' }),
    request('/api/v1/loans', { body: { readerId: '5', copyId: '11', readerVersion: '1', copyVersion: '1' }, cookie, key: 'lab5-api-race-b' }),
  ]);
  assert.deepEqual(race.map((result) => result.status).sort(), [201, 409]);
  assert.equal(race.find((result) => result.status === 409).json.error.code, 'COPY_ALREADY_ON_LOAN');
  assert.equal(Number((await pool.query('SELECT count(*)::int AS total FROM loans')).rows[0].total) - beforeRace, 1);
  results.push('F31 одночасна видача: HTTP 201 і 409, видач +1');

  const sameDay = await check('F21 повернення підручника сьогодні', 201, null,
    { readerId: '5', copyId: '12', readerVersion: '1', copyVersion: '1', dueDate: today },
    cookie, 'lab5-api-f21', 1);
  assert.equal(sameDay.json.data.currentDueDate, today);

  const returned = await request(`/api/v1/loans/${worn.json.data.id}/return`, {
    body: { version: worn.json.data.version, condition: 'good', defectDescription: null },
    cookie, key: 'lab5-api-return',
  });
  assert.equal(returned.status, 200);
  assert.equal(returned.json.data.status, 'returned');
  results.push('G07 повернення примірника: HTTP 200, статус returned');

  const noSession = await check('F39 без сеансу', 401, 'AUTHENTICATION_REQUIRED',
    { readerId: '5', copyId: '11' }, null, 'lab5-api-no-session');
  assert.equal(noSession.status, 401);

  for (const line of results) console.log(line);
  console.log(`Пройдено перевірок API: ${results.length}; тестова БД: obriy_lib_test.`);
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await pool.end();
}
