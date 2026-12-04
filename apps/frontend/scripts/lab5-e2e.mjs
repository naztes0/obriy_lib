import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const requireBackend = createRequire(new URL('../../backend/package.json', import.meta.url));
const pg = requireBackend('pg');
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).pathname !== '/obriy_lib_test') {
  throw new Error('TEST_DATABASE_URL must point to obriy_lib_test');
}
const pool = new pg.Pool({ connectionString: databaseUrl });
const database = await pool.query('SELECT current_database() AS name');
assert.equal(database.rows[0].name, 'obriy_lib_test');

let baseUrl = process.env.LAB5_FRONTEND_URL ?? 'http://127.0.0.1:5173';
const faultBaseUrl = process.env.LAB5_FAULT_FRONTEND_URL ?? 'http://127.0.0.1:5174';
const chromePath = process.env.LAB5_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (days) => {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const sqlDate = (value) => value instanceof Date
  ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value)
  : value;
const cases = [];
const results = [];

function register(id, run, options = {}) { cases.push({ id, run, ...options }); }

async function startFaultProxy(mode) {
  const child = spawn(process.execPath, ['scripts/lab5-fault-proxy.js'], {
    cwd: new URL('../../backend/', import.meta.url),
    env: { ...process.env, LAB5_FAULT: mode, LAB5_PROXY_PORT: '3001', LAB5_UPSTREAM: 'http://127.0.0.1:3000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (part) => { output += part.toString(); });
  child.stderr.on('data', (part) => { output += part.toString(); });
  for (let attempt = 0; attempt < 50 && !output.includes('Lab 5 fault proxy on'); attempt++) {
    if (child.exitCode != null) throw new Error(`Fault proxy exited: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!output.includes('Lab 5 fault proxy on')) throw new Error(`Fault proxy did not start: ${output}`);
  return child;
}

function seed() {
  execFileSync(process.execPath, ['--env-file=../../.env', 'scripts/seed-lab5.js'], {
    cwd: new URL('../../backend/', import.meta.url),
    stdio: 'pipe',
    timeout: 30_000,
  });
}

async function loanCount() {
  return Number((await pool.query('SELECT count(*)::int AS count FROM loans')).rows[0].count);
}
async function eventCount() {
  return Number((await pool.query('SELECT count(*)::int AS count FROM loan_status_events')).rows[0].count);
}
async function apiLoan(context, body, key) {
  const response = await context.request.post(`${baseUrl}/api/v1/loans`, {
    data: body,
    headers: { 'Idempotency-Key': key },
  });
  return { status: response.status(), json: await response.json() };
}
const ordinary = { readerId: '1', copyId: '1', readerVersion: '1', copyVersion: '1' };

async function login(page, role = 'librarian') {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel('Логін').fill(role === 'manager' ? 'lab5manager' : 'lab5librarian');
  await page.getByLabel('Пароль').fill('Lab5-only-2026!');
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.waitForURL(/\/books(?:\/\d+)?$/);
}

async function book(page, bookId = 1) {
  await page.goto(`${baseUrl}/books/${bookId}`);
  await page.getByRole('heading', { name: 'Примірники' }).waitFor();
}

function copyRow(page, inventory) {
  return page.locator('tbody tr').filter({ hasText: inventory });
}

async function issue(page, inventory = 'LAB5-C01') {
  await book(page, inventory.startsWith('LAB5-T') ? 2 : 1);
  const row = copyRow(page, inventory);
  assert.equal(await row.count(), 1, `Missing copy ${inventory}`);
  await row.getByRole('button', { name: 'Видати' }).click();
  await page.getByRole('dialog', { name: 'Оформлення видачі' }).waitFor();
  return page.getByRole('dialog');
}

async function chooseReader(dialog, ticket = 'LAB5-001') {
  await dialog.getByRole('combobox', { name: 'Пошук читача' }).fill(ticket);
  const option = dialog.locator('.pick-list button').filter({ hasText: ticket });
  await option.waitFor();
  await option.click();
}

async function ready(page, { inventory = 'LAB5-C01', ticket = 'LAB5-001', dueDate } = {}) {
  const dialog = await issue(page, inventory);
  await chooseReader(dialog, ticket);
  if (dueDate) await dialog.locator('input[type="date"]').fill(dueDate);
  await dialog.getByRole('checkbox', { name: /Примірник оглянуто/ }).check();
  return dialog;
}

async function review(dialog) {
  await dialog.getByRole('button', { name: 'Перевірити видачу' }).click();
  await dialog.getByRole('heading', { name: 'Перевірити та підтвердити видачу' }).waitFor();
}

async function confirm(page, dialog) {
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await page.waitForURL(/\/loans\/\d+$/);
}

async function changeCondition(page, inventory, condition, defect = '') {
  await book(page, inventory.startsWith('LAB5-T') ? 2 : 1);
  const row = copyRow(page, inventory);
  await row.locator('summary').click();
  await row.getByRole('button', { name: 'Стан', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: new RegExp(`Фізичний стан.*${inventory}`) });
  await dialog.getByLabel('Стан').selectOption(condition);
  if (condition !== 'good') await dialog.getByLabel('Опис дефектів').fill(defect);
  await dialog.getByLabel('Причина зміни').fill('Огляд перед видачею');
  await dialog.getByRole('button', { name: 'Зберегти стан' }).click();
  await dialog.waitFor({ state: 'hidden' });
}

for (const [id, ticket, due] of [
  ['F01', 'LAB5-003', today], ['F02', 'LAB5-001', addDays(30)], ['F03', 'LAB5-005', addDays(30)],
]) register(id, async (page) => {
  const dialog = await ready(page, { ticket });
  await confirm(page, dialog);
  assert.equal(await loanCount(), 3);
  const loan = (await pool.query('SELECT * FROM loans ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(sqlDate(loan.current_due_date), due);
  await page.getByText('LAB5-C01').waitFor();
});

register('F04', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('checkbox', { name: /Примірник оглянуто/ }).check();
  assert.equal(await dialog.getByRole('button', { name: 'Перевірити видачу' }).isDisabled(), true);
  assert.equal(await loanCount(), 2);
});

register('F05', async (page) => {
  const dialog = await issue(page);
  await chooseReader(dialog);
  assert.match(await dialog.innerText(), /LAB5-001/);
  assert.equal(await dialog.locator('.reader-picker__dropdown').count(), 0);
});

register('F06', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('combobox', { name: 'Пошук читача' }).fill('Іваненко Іван');
  await dialog.locator('.pick-list button').filter({ hasText: 'LAB5-001' }).waitFor();
  assert.equal(await dialog.locator('.pick-list button').filter({ hasText: 'Іваненко Іван' }).count(), 2);
  await dialog.locator('.pick-list button').filter({ hasText: 'LAB5-002' }).click();
  assert.match(await dialog.innerText(), /LAB5-002/);
  assert.match(await dialog.innerText(), /Строк скорочено до завершення квитка/);
});

register('F07', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('button', { name: 'Зареєструвати нового читача' }).click();
  const form = page.getByRole('dialog', { name: 'Новий читач' });
  await form.getByLabel('ПІБ').fill('Сидоренко Оксана');
  await form.getByLabel('Особистий телефон').fill('+380501234567');
  await form.getByLabel('Клас').selectOption({ label: '8-А' });
  await form.getByLabel('Квиток чинний до').fill(addDays(365));
  await form.getByLabel('Номер читацького квитка').fill('LAB5-009');
  await form.getByRole('button', { name: 'Зберегти' }).click();
  await form.waitFor({ state: 'hidden' });
  assert.match(await page.getByRole('dialog', { name: 'Оформлення видачі' }).innerText(), /LAB5-009/);
  assert.equal(Number((await pool.query('SELECT count(*)::int AS count FROM readers')).rows[0].count), 9);
  assert.equal(await loanCount(), 2);
});

register('F08', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('button', { name: 'Зареєструвати нового читача' }).click();
  const form = page.getByRole('dialog', { name: 'Новий читач' });
  await form.getByLabel('ПІБ').fill('Сидоренко Оксана');
  await form.getByLabel('Особистий телефон').fill('0501234567');
  await form.getByLabel('Клас').selectOption({ label: '8-А' });
  await form.getByLabel('Квиток чинний до').fill(addDays(365));
  await form.getByLabel('Номер читацького квитка').fill('LAB5-009');
  await form.getByRole('button', { name: 'Зберегти' }).click();
  assert.equal(await form.isVisible(), true);
  assert.equal(await form.getByLabel('Особистий телефон').evaluate((e) => e.validity.valid), false);
  assert.equal(Number((await pool.query('SELECT count(*)::int AS count FROM readers')).rows[0].count), 8);
});

for (const [id, ticket, reason] of [
  ['F10', 'LAB5-007', 'заблокований'],
  ['F11', 'LAB5-004', 'квиток завершився'], ['F12', 'LAB5-008', 'роботу в ліцеї завершено'],
]) register(id, async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('combobox', { name: 'Пошук читача' }).fill(ticket);
  const option = dialog.locator('.pick-list button').filter({ hasText: ticket });
  await option.waitFor();
  assert.equal(await option.isDisabled(), true);
  assert.match(await option.innerText(), new RegExp(reason));
  assert.equal(await loanCount(), 2);
});

register('F09', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('combobox', { name: 'Пошук читача' }).fill('LAB5-006');
  await dialog.getByText('Читачів не знайдено.').waitFor();
  assert.equal(await dialog.locator('.pick-list button').count(), 0);
  assert.equal(await loanCount(), 2);
});

for (const [id, inventory, reason] of [
  ['F13', 'LAB5-C05', 'видано читачу'], ['F14', 'LAB5-C04', 'тимчасово недоступний'],
  ['F15', 'LAB5-C06', 'втрачений'], ['F15a', 'LAB5-C07', 'примірник в архіві'],
]) register(id, async (page) => {
  await book(page);
  const row = copyRow(page, inventory);
  assert.equal(await row.getByRole('button', { name: 'Видати' }).isDisabled(), true);
  assert.match(await row.innerText(), new RegExp(reason));
  assert.equal(await loanCount(), 2);
});

register('F16', async (page) => {
  const dialog = await ready(page);
  assert.equal(await dialog.getByRole('button', { name: 'Перевірити видачу' }).isEnabled(), true);
  await review(dialog);
  assert.match(await dialog.innerText(), /Стан: Добрий/);
  assert.equal(await loanCount(), 2);
});

register('F17', async (page) => {
  const dialog = await ready(page, { inventory: 'LAB5-C02' });
  await confirm(page, dialog);
  const loan = (await pool.query('SELECT issue_condition, issue_defect_snapshot FROM loans ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(loan.issue_condition, 'worn');
  assert.equal(loan.issue_defect_snapshot, 'Потерта обкладинка');
});

register('F18', async (page) => {
  await book(page);
  assert.equal(await copyRow(page, 'LAB5-C08').getByRole('button', { name: 'Видати' }).isDisabled(), true);
  await changeCondition(page, 'LAB5-C08', 'good');
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('tbody tr')].find((item) => item.textContent.includes('LAB5-C08'));
    return row?.querySelector('button')?.disabled === false;
  });
  const dialog = await ready(page, { inventory: 'LAB5-C08' });
  await review(dialog);
});

register('F19', async (page) => {
  const dialog = await issue(page);
  await chooseReader(dialog);
  assert.equal(await dialog.getByRole('button', { name: 'Перевірити видачу' }).isDisabled(), true);
  assert.equal(await loanCount(), 2);
});

register('F20', async (page) => {
  await changeCondition(page, 'LAB5-C01', 'damaged', 'Відсутня сторінка');
  const row = copyRow(page, 'LAB5-C01');
  assert.equal(await row.getByRole('button', { name: 'Видати' }).isDisabled(), true);
  assert.match(await row.innerText(), /Пошкоджений/);
  assert.equal(await loanCount(), 2);
});

for (const [id, ticket, date, expected] of [
  ['F21', 'LAB5-001', today, today], ['F22', 'LAB5-001', null, addDays(30)],
  ['F23', 'LAB5-001', addDays(365), addDays(365)],
  ['F24', 'LAB5-002', addDays(365), addDays(10)],
]) register(id, async (page) => {
  const dialog = await ready(page, { inventory: 'LAB5-T01', ticket, dueDate: date });
  if (id === 'F24') assert.match(await dialog.innerText(), /Строк скорочено до завершення квитка/);
  await confirm(page, dialog);
  const loan = (await pool.query('SELECT current_due_date FROM loans ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(sqlDate(loan.current_due_date), expected);
});

register('F25', async (page) => {
  const dialog = await ready(page, { inventory: 'LAB5-T01', dueDate: addDays(-1) });
  assert.equal(await dialog.getByRole('button', { name: 'Перевірити видачу' }).isDisabled(), true);
  assert.equal(await loanCount(), 2);
});

register('F26', async (page) => {
  const dialog = await issue(page, 'LAB5-T01');
  const date = dialog.locator('input[type="date"]');
  await date.evaluate((element) => { element.value = '2026-02-29'; element.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.notEqual(await date.inputValue(), '2026-02-29');
  assert.equal(await loanCount(), 2);
});

register('F27', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('button', { name: 'Зафіксувати фактичний стан' }).click();
  const condition = page.getByRole('dialog', { name: /Фізичний стан/ });
  await condition.getByLabel('Стан').selectOption('worn');
  await condition.getByLabel('Причина зміни').fill('Огляд перед видачею');
  assert.equal(await condition.getByRole('button', { name: 'Зберегти стан' }).isDisabled(), true);
});

for (const [id, defect] of [['F28', 'Потерта обкладинка'], ['F28a', 'шов'], ['F28b', 'А'.repeat(500)]]) {
  register(id, async (page) => {
    const dialog = await issue(page);
    await dialog.getByRole('button', { name: 'Зафіксувати фактичний стан' }).click();
    const condition = page.getByRole('dialog', { name: /Фізичний стан/ });
    await condition.getByLabel('Стан').selectOption('worn');
    await condition.getByLabel('Опис дефектів').fill(defect);
    await condition.getByLabel('Причина зміни').fill('Огляд перед видачею');
    await condition.getByRole('button', { name: 'Зберегти стан' }).click();
    await page.getByRole('dialog', { name: 'Оформлення видачі' }).waitFor();
    const readyDialog = page.getByRole('dialog');
    await chooseReader(readyDialog);
    await readyDialog.getByRole('checkbox', { name: /Примірник оглянуто/ }).check();
    await confirm(page, readyDialog);
    const loan = (await pool.query('SELECT issue_condition, issue_defect_snapshot FROM loans ORDER BY id DESC LIMIT 1')).rows[0];
    assert.equal(loan.issue_condition, 'worn');
    assert.equal(loan.issue_defect_snapshot, defect);
  });
}

for (const [id, body, field] of [
  ['F12a', { readerId: 'abc', copyId: '1' }, 'readerId'],
  ['F15b', { readerId: '1', copyId: 'abc' }, 'copyId'],
  ['F26a', { ...ordinary, copyId: '10', dueDate: '2026-02-29' }, 'dueDate'],
  ['F31a', { ...ordinary, readerVersion: 'abc' }, 'readerVersion'],
]) register(id, async (_page, context) => {
  const response = await apiLoan(context, body, `lab5-e2e-${id}`);
  assert.equal(response.status, 400);
  assert.equal(response.json.error.code, 'VALIDATION_ERROR');
  assert.ok(response.json.error.details?.fields?.[field]);
  assert.equal(await loanCount(), 2);
});

register('F33', async (_page, context) => {
  const beforeEvents = await eventCount();
  const first = await apiLoan(context, ordinary, 'lab5-e2e-repeat');
  const second = await apiLoan(context, ordinary, 'lab5-e2e-repeat');
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(second.json.data.id, first.json.data.id);
  assert.equal(await loanCount(), 3);
  assert.equal(await eventCount(), beforeEvents + 1);
});

register('F33a', async (_page, context) => {
  const key = 'K'.repeat(128);
  const beforeEvents = await eventCount();
  const first = await apiLoan(context, ordinary, key);
  const second = await apiLoan(context, ordinary, key);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(second.json.data.id, first.json.data.id);
  assert.equal(await loanCount(), 3);
  assert.equal(await eventCount(), beforeEvents + 1);
});

register('F34', async (_page, context) => {
  const first = await apiLoan(context, ordinary, 'lab5-e2e-first');
  assert.equal(first.status, 201);
  const beforeEvents = await eventCount();
  const second = await apiLoan(context, ordinary, 'lab5-e2e-second');
  assert.equal(second.status, 409);
  assert.equal(second.json.error.code, 'COPY_ALREADY_ON_LOAN');
  assert.equal(await loanCount(), 3);
  assert.equal(await eventCount(), beforeEvents);
});

register('F29', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await login(second);
    await second.goto(`${baseUrl}/readers/1`);
    await second.getByRole('button', { name: 'Редагувати' }).click();
    const form = second.getByRole('dialog', { name: 'Редагування читача' });
    await form.getByLabel('Адреса').fill('Нова адреса ЛР5');
    await form.getByRole('button', { name: 'Зберегти' }).click();
    await form.waitFor({ state: 'hidden' });
    await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
    await dialog.getByRole('alert').filter({ hasText: /змінився|оновіть/i }).waitFor();
    assert.equal(await loanCount(), 2);
  } finally { await other.close(); }
});

register('F30', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await login(second);
    await changeCondition(second, 'LAB5-C01', 'worn', 'Потерта обкладинка');
    await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
    await dialog.getByRole('alert').filter({ hasText: /змінився|оновіть/i }).waitFor();
    assert.equal(await loanCount(), 2);
  } finally { await other.close(); }
});

register('F31', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await login(second);
    const secondDialog = await ready(second, { ticket: 'LAB5-005' });
    await confirm(second, secondDialog);
    await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await loanCount(), 3);
    assert.equal(Number((await pool.query("SELECT count(*)::int AS count FROM loans WHERE copy_id = 1 AND status = 'issued'")).rows[0].count), 1);
  } finally { await other.close(); }
});

register('F32', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).evaluate((button) => {
    button.click(); button.click();
  });
  await page.waitForURL(/\/loans\/\d+$/);
  assert.equal(await loanCount(), 3);
  assert.equal(Number((await pool.query("SELECT count(*)::int AS count FROM loans WHERE copy_id = 1 AND status = 'issued'")).rows[0].count), 1);
});

for (const [id, mode, firstLoanCount] of [
  ['F35', 'drop', 3], ['F36', 'delay', 3], ['F37', 'http500', 2],
]) register(id, async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await dialog.getByText('Перевірте незавершену операцію').waitFor({ timeout: 15_000 });
  assert.equal(await loanCount(), firstLoanCount);
  await dialog.getByRole('button', { name: 'Закрити' }).click();
  await page.getByRole('button', { name: 'Перевірити результат' }).click();
  await page.getByText('Результат операції підтверджено.').waitFor();
  assert.equal(await loanCount(), 3);
  assert.equal(Number((await pool.query("SELECT count(*)::int AS count FROM loans WHERE copy_id = 1 AND status = 'issued'")).rows[0].count), 1);
}, { fault: mode });

register('F38', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await dialog.getByText('Перевірте незавершену операцію').waitFor({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Закрити' }).click();
  const second = await ready(page, { inventory: 'LAB5-C02' });
  await review(second);
  await second.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await second.getByRole('alert').filter({ hasText: /Спочатку перевірте результат попередньої операції/ }).waitFor();
  assert.equal(await loanCount(), 3);
  assert.equal(Number((await pool.query('SELECT count(*)::int AS count FROM loans WHERE copy_id = 2')).rows[0].count), 0);
}, { fault: 'drop' });

register('F39', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await pool.query('UPDATE staff_sessions SET revoked_at = now() WHERE staff_id = 2 AND revoked_at IS NULL');
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await page.waitForURL('**/login');
  assert.equal(await loanCount(), 2);
});

register('F40', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  const manager = await browser.newContext();
  try {
    const second = await manager.newPage();
    await login(second, 'manager');
    await second.goto(`${baseUrl}/staff`);
    const staffRow = second.locator('tbody tr').filter({ hasText: 'lab5librarian' });
    await staffRow.getByRole('button', { name: 'Заблокувати' }).click();
    await staffRow.getByText('Заблоковано').waitFor();
    await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
    await page.waitForURL('**/login');
    assert.equal(await loanCount(), 2);
  } finally { await manager.close(); }
});

register('F41', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await dialog.getByText('Перевірте незавершену операцію').waitFor({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Закрити' }).click();
  await page.getByRole('button', { name: 'Вийти' }).click();
  await page.waitForURL('**/login');
  await login(page);
  await page.getByRole('button', { name: 'Перевірити результат' }).waitFor();
  await page.getByRole('button', { name: 'Перевірити результат' }).click();
  await page.getByText('Результат операції підтверджено.').waitFor();
  assert.equal(await loanCount(), 3);
}, { fault: 'drop' });

for (const [id, role] of [['F42', 'other'], ['F42a', 'manager']]) register(id, async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await dialog.getByText('Перевірте незавершену операцію').waitFor({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Закрити' }).click();
  await page.getByRole('button', { name: 'Вийти' }).click();
  await page.waitForURL('**/login');
  await page.getByLabel('Логін').fill(role === 'manager' ? 'lab5manager' : 'lab5worker2');
  await page.getByLabel('Пароль').fill('Lab5-only-2026!');
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.waitForURL(/\/books(?:\/\d+)?$/);
  assert.equal(await page.getByRole('button', { name: 'Перевірити результат' }).count(), 0);
  assert.equal(await loanCount(), 3);
}, { fault: 'drop' });

register('F45a', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Підтвердити видачу' }).click();
  await page.getByRole('button', { name: 'Зачекайте…' }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Закрити' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), true);
  await dialog.getByText('Перевірте незавершену операцію').waitFor({ timeout: 15_000 });
  assert.equal(await loanCount(), 3);
}, { fault: 'delay' });

register('F43', async (page) => {
  const dialog = await issue(page);
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await loanCount(), 2);
});

register('F44', async (page) => {
  await changeCondition(page, 'LAB5-T01', 'worn', 'Потерта обкладинка');
  const dialog = await ready(page, { inventory: 'LAB5-T01', dueDate: addDays(10) });
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  assert.equal(await loanCount(), 2);
  assert.equal((await pool.query('SELECT condition FROM book_copies WHERE inventory_number = $1', ['LAB5-T01'])).rows[0].condition, 'worn');
});

register('F45', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  assert.equal(await loanCount(), 2);
});

register('F46', async (page) => {
  const dialog = await ready(page);
  await review(dialog);
  await dialog.getByRole('button', { name: 'Назад до редагування' }).click();
  await dialog.getByRole('button', { name: 'Змінити' }).click();
  await chooseReader(dialog, 'LAB5-002');
  await review(dialog);
  assert.match(await dialog.innerText(), /LAB5-002/);
  assert.equal(await loanCount(), 2);
});

register('F47', async (page) => {
  const dialog = await ready(page);
  await confirm(page, dialog);
  const detail = page.locator('main');
  for (const [label, expected] of [['Іваненко Іван', '/readers/1'], ['Кобзар ЛР5', '/books/1']]) {
    const link = detail.getByRole('link', { name: label }).first();
    assert.match(await link.getAttribute('href'), new RegExp(`${expected}$`));
  }
  assert.equal(await loanCount(), 3);
});

const filter = new Set((process.env.LAB5_CASES ?? '').split(',').filter(Boolean));
try {
  for (const { id, run, fault } of cases.filter((entry) => !filter.size || filter.has(entry.id))) {
    let context; let proxy;
    try {
      seed();
      baseUrl = fault ? faultBaseUrl : (process.env.LAB5_FRONTEND_URL ?? 'http://127.0.0.1:5173');
      if (fault) proxy = await startFaultProxy(fault);
      context = await browser.newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(7_000);
      await login(page);
      await run(page, context);
      results.push({ id, status: 'passed' });
      console.log(`${id}: passed`);
    } catch (error) {
      results.push({ id, status: 'failed', error: error.message });
      console.error(`${id}: failed: ${error.message}`);
    } finally {
      await context?.close();
      if (proxy) { proxy.kill(); await once(proxy, 'exit'); }
    }
  }
} finally {
  await browser.close();
  await pool.end();
}
if (process.env.LAB5_RESULT_FILE) {
  writeFileSync(process.env.LAB5_RESULT_FILE, JSON.stringify({
    executedAt: new Date().toISOString(),
    database: 'obriy_lib_test',
    directFrontend: process.env.LAB5_FRONTEND_URL ?? 'http://127.0.0.1:5173',
    faultFrontend: faultBaseUrl,
    cases: results.length,
    passed: results.filter((result) => result.status === 'passed').length,
    results,
  }, null, 2));
}
console.log(JSON.stringify({ cases: results.length, passed: results.filter((r) => r.status === 'passed').length, results }, null, 2));
if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
