import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoanRepository } from '../src/modules/loans/loan-repository.js';
import { createIssueDbFixture } from './support/issue-db-fixture.js';

const connectionString = process.env.TEST_DATABASE_URL;

test('loan issue persists atomically, is idempotent and prevents concurrent duplicate issues',
  { skip: !connectionString && 'Set TEST_DATABASE_URL to a disposable PostgreSQL database' },
  async () => {
    const fixture = await createIssueDbFixture(connectionString);
    const repository = new LoanRepository(fixture.pool);
    const input = (reader, copy, requestKey) => ({
      readerId: String(reader.id), copyId: String(copy.id),
      readerVersion: String(reader.version), copyVersion: String(copy.version),
      issueDate: '2026-11-03', defaultDueDate: '2026-12-03', dueDate: null,
      actorId: fixture.actorId, requestKey,
    });
    const count = async (table) => Number((await fixture.pool.query(`SELECT count(*)::int AS total FROM ${table}`)).rows[0].total);

    try {
      const first = input(fixture.readers[0], fixture.copies[0], 'lab5-first');
      const created = await repository.issueLoan(first);
      assert.equal(created.status, 'created');
      assert.equal((await repository.findById(created.loanId)).status, 'issued');
      assert.equal(await count('loans'), 1);
      assert.equal(await count('loan_status_events'), 1);
      assert.equal(await count('book_copy_events'), 1);
      assert.equal(await count('processed_requests'), 1);

      assert.deepEqual(await repository.issueLoan(first), { status: 'repeated', loanId: created.loanId });
      assert.equal(await count('loans'), 1);
      assert.equal(await count('loan_status_events'), 1);

      const rejected = await repository.issueLoan(input(fixture.readers[2], fixture.copies[1], 'lab5-expired'));
      assert.deepEqual(rejected, { status: 'ticket_expired' });
      assert.equal(await count('loans'), 1);
      assert.equal(await count('processed_requests'), 1);
      assert.equal(await count('loan_status_events'), 1);
      assert.equal(await count('book_copy_events'), 1);

      const concurrent = await Promise.all([
        repository.issueLoan(input(fixture.readers[0], fixture.copies[1], 'lab5-race-a')),
        repository.issueLoan(input(fixture.readers[1], fixture.copies[1], 'lab5-race-b')),
      ]);
      assert.deepEqual(concurrent.map((result) => result.status).sort(), ['copy_on_loan', 'created']);
      assert.equal(await count('loans'), 2);
      assert.equal(await count('loan_status_events'), 2);
      assert.equal(await count('book_copy_events'), 2);
      assert.equal(await count('processed_requests'), 2);
    } finally {
      await fixture.close();
    }
  });
