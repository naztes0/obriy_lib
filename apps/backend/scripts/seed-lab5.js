import pg from 'pg';
import { hashPassword } from '../src/modules/auth/password.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required');
const pool = new pg.Pool({ connectionString });
const client = await pool.connect();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (days) => {
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

try {
  const database = await client.query('SELECT current_database() AS name');
  if (database.rows[0].name !== 'obriy_lib_test') throw new Error('Refusing to seed a database other than obriy_lib_test');
  await client.query('BEGIN');
  const tables = await client.query(`SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`);
  if (!tables.rowCount) throw new Error('Run migrations before seeding');
  await client.query(`TRUNCATE ${tables.rows.map(({ tablename }) => `"public"."${tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);

  const manager = await client.query(`INSERT INTO staff_accounts (login, display_name, password_hash, role)
    VALUES ('lab5manager', 'Завідувач ЛР5', $1, 'manager') RETURNING id`,
  [await hashPassword('Lab5-only-2026!')]);
  await client.query(`INSERT INTO staff_accounts (login, display_name, password_hash, role)
    VALUES ('lab5librarian', 'Бібліотекар ЛР5', $1, 'librarian')`,
  [await hashPassword('Lab5-only-2026!')]);
  for (let index = 2; index <= 4; index++) {
    await client.query(`INSERT INTO staff_accounts (login, display_name, password_hash, role)
      VALUES ($1, $2, $3, 'librarian')`,
    [`lab5worker${index}`, `Бібліотекар ЛР5 №${index}`, await hashPassword('Lab5-only-2026!')]);
  }

  let classId;
  for (const name of ['8-А', '8-Б', '9-А', '10-А', '11-А']) {
    const row = await client.query('INSERT INTO school_classes (name) VALUES ($1) RETURNING id', [name]);
    if (name === '8-А') classId = row.rows[0].id;
  }
  const authorNames = ['Тарас Шевченко', 'Тестовий автор підручника', 'Іван Франко', 'Леся Українка', 'Ольга Кобилянська'];
  const authorIds = [];
  for (const name of authorNames) {
    authorIds.push((await client.query('INSERT INTO authors (name) VALUES ($1) RETURNING id', [name])).rows[0].id);
  }
  const books = [];
  for (const [index, title] of ['Кобзар ЛР5', 'Алгебра 8 клас ЛР5', 'Захар Беркут ЛР5', 'Лісова пісня ЛР5', 'Земля ЛР5'].entries()) {
    const book = await client.query(`INSERT INTO books (title, publisher, publication_year, is_textbook)
      VALUES ($1, 'Тестове видавництво ЛР5', 2026, $2) RETURNING id`, [title, index === 1]);
    books.push(book.rows[0].id);
    await client.query('INSERT INTO book_authors (book_id, author_id, position) VALUES ($1, $2, 1)', [book.rows[0].id, authorIds[index]]);
  }

  const readers = [];
  const readerData = [
    ['Іваненко Іван', 'student', addDays(365), null],
    ['Іваненко Іван', 'student', addDays(10), null],
    ['Петренко Марія', 'student', today, null],
    ['Коваленко Олена', 'student', addDays(-1), null],
    ['Мельник Андрій', 'employee', null, null],
    ['Архівний Читач', 'student', addDays(365), null],
    ['Заблокований Читач', 'student', addDays(365), null],
    ['Звільнений Працівник', 'employee', null, today],
  ];
  for (const [index, [name, category, expiresOn, endedOn]] of readerData.entries()) {
    const reader = await client.query('INSERT INTO readers DEFAULT VALUES RETURNING id');
    await client.query(`INSERT INTO reader_personal_data
      (reader_id, full_name, category, class_id, phone, ticket_number, ticket_type, ticket_expires_on, employment_ended_on, archived_at, archive_reason)
      VALUES ($1, $2, $3, $4, '+380501234567', $5, 'existing', $6, $7, $8, $9)`,
    [reader.rows[0].id, name, category, category === 'student' ? classId : null,
      `LAB5-00${index + 1}`, expiresOn, endedOn, index === 5 ? new Date() : null,
      index === 5 ? 'Тестовий архівний стан' : null]);
    readers.push(reader.rows[0].id);
  }

  const copies = [];
  const copyStates = [
    ['good', null, false, false, false],
    ['worn', 'Потерта обкладинка', false, false, false],
    ['damaged', 'Відсутня сторінка', false, false, false],
    ['good', null, true, false, false],
    ['good', null, false, false, false],
    ['good', null, false, true, false],
    ['good', null, false, false, true],
    ['unrecorded', null, false, false, false],
    ['good', null, false, false, false],
  ];
  for (const [index, [condition, defect, unavailable, lost, archived]] of copyStates.entries()) {
    const copy = await client.query(`INSERT INTO book_copies
      (book_id, inventory_number, condition, defect_description, is_temporarily_unavailable, is_lost, archived_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [books[0], `LAB5-C0${index + 1}`, condition, defect, unavailable, lost, archived ? new Date() : null]);
    copies.push(copy.rows[0].id);
  }
  for (const number of ['LAB5-T01', 'LAB5-T02', 'LAB5-T03']) {
    await client.query(`INSERT INTO book_copies (book_id, inventory_number, condition)
      VALUES ($1, $2, 'good')`, [books[1], number]);
  }
  const openLoan = async (readerId, copyId, dueDate) => {
    const loan = await client.query(`INSERT INTO loans
      (reader_id, copy_id, issued_by, initial_due_date, current_due_date, status,
       issue_condition, reader_category_snapshot, class_name_snapshot)
      VALUES ($1, $2, $3, $4, $4, 'issued', 'good', 'student', '8-А') RETURNING id`,
    [readerId, copyId, manager.rows[0].id, dueDate]);
    return loan.rows[0].id;
  };
  await openLoan(readers[0], copies[4], addDays(30));
  const blockedLoan = await openLoan(readers[6], copies[8], addDays(-8));
  await client.query(`INSERT INTO reader_blocks
    (reader_id, source_loan_id, source_loan_reference, reason_code, confirmed_by, minimum_until)
    VALUES ($1, $2, $2, 'overdue', $3, $4)`,
  [readers[6], blockedLoan, manager.rows[0].id, addDays(2)]);
  await client.query('COMMIT');
  console.log('Seeded obriy_lib_test: 5 staff, 5 classes, 5 authors, 5 books, 12 copies, 8 readers, 2 open loans.');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
