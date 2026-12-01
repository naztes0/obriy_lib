import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const migrationsDirectory = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

// Each run gets its own schema, so fixtures never touch application tables.
export async function createIssueDbFixture(connectionString) {
  const schema = `lab5_issue_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString });
  let pool;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}`, max: 4 });
    const migrationFiles = (await readdir(migrationsDirectory))
      .filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
    for (const name of migrationFiles) {
      await pool.query(await readFile(join(migrationsDirectory, name), 'utf8'));
    }

    const actor = await pool.query(`INSERT INTO staff_accounts (login, display_name, password_hash, role)
      VALUES ('lab5', 'Тестовий працівник', 'fixture-only', 'librarian') RETURNING id`);
    const schoolClass = await pool.query(`INSERT INTO school_classes (name) VALUES ('10-А') RETURNING id`);
    const book = await pool.query(`INSERT INTO books (title, publisher, publication_year)
      VALUES ('Тестове видання', 'Тестове видавництво', 2026) RETURNING id`);
    const copies = [];
    for (const inventoryNumber of ['LAB5-1', 'LAB5-2']) {
      const copy = await pool.query(`INSERT INTO book_copies (book_id, inventory_number, condition)
        VALUES ($1, $2, 'good') RETURNING id, version`, [book.rows[0].id, inventoryNumber]);
      copies.push(copy.rows[0]);
    }
    const readers = [];
    for (const [index, expiresOn] of ['2027-06-30', '2027-06-30', '2026-11-02'].entries()) {
      const reader = await pool.query('INSERT INTO readers DEFAULT VALUES RETURNING id');
      const data = await pool.query(`INSERT INTO reader_personal_data
        (reader_id, full_name, category, class_id, phone, ticket_number, ticket_type, ticket_expires_on)
        VALUES ($1, $2, 'student', $3, '+380501234567', $4, 'existing', $5)
        RETURNING reader_id AS id, version`,
      [reader.rows[0].id, `Тестовий читач ${index + 1}`, schoolClass.rows[0].id, `LAB5-${index + 1}`, expiresOn]);
      readers.push(data.rows[0]);
    }
    return {
      pool,
      actorId: String(actor.rows[0].id),
      readers,
      copies,
      async close() {
        await pool.end();
        await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
        await admin.end();
      },
    };
  } catch (error) {
    if (pool) await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
    throw error;
  }
}
