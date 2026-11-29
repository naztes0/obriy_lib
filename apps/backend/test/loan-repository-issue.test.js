import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoanRepository } from '../src/modules/loans/loan-repository.js';

const input = {
  readerId: '10', copyId: '20', readerVersion: '1', copyVersion: '1',
  issueDate: '2026-11-03', defaultDueDate: '2026-12-03', dueDate: null,
  actorId: '2', requestKey: 'issue-1',
};

function issueFixture({ reader = {}, copy = {}, blocked = false, onLoan = false,
  textbook = false, repeated = false, failAt = null } = {}) {
  const calls = [];
  let released = false;
  const readerRow = {
    reader_id: '10', version: '1', category: 'student',
    ticket_expires_on: '2027-06-30', employment_ended_on: null,
    archived_at: null, class_name: '10-А', ...reader,
  };
  const copyRow = {
    id: '20', version: '1', condition: 'good', defect_description: null,
    is_temporarily_unavailable: false, is_lost: false, archived_at: null,
    book_id: '30', book_archived_at: null, is_textbook: textbook, ...copy,
  };
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (failAt && sql.includes(failAt)) throw new Error('database failure');
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return {};
      if (sql.includes('INSERT INTO processed_requests')) {
        return repeated ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ id: '1' }] };
      }
      if (sql.includes('SELECT result_entity_id FROM processed_requests')) {
        return { rowCount: 1, rows: [{ result_entity_id: '99' }] };
      }
      if (sql.includes('FROM reader_personal_data rpd')) {
        return { rowCount: 1, rows: [readerRow] };
      }
      if (sql.includes('FROM reader_blocks')) {
        return { rowCount: blocked ? 1 : 0, rows: blocked ? [{ id: '5' }] : [] };
      }
      if (sql.includes('FROM book_copies bc JOIN books b')) {
        return { rowCount: 1, rows: [copyRow] };
      }
      if (sql.includes('FROM loans WHERE copy_id')) {
        return { rowCount: onLoan ? 1 : 0, rows: onLoan ? [{ id: '6' }] : [] };
      }
      if (sql.includes('INSERT INTO loans')) return { rowCount: 1, rows: [{ id: '99' }] };
      return { rowCount: 1, rows: [] };
    },
    release() { released = true; },
  };
  return {
    repository: new LoanRepository({ connect: async () => client }), calls,
    get released() { return released; },
  };
}

function statements(fixture, phrase) {
  return fixture.calls.filter(({ sql }) => sql.includes(phrase));
}

test('issuing a copy commits one loan, audit events and the stored request result', async () => {
  const fixture = issueFixture();
  const result = await fixture.repository.issueLoan(input);

  assert.deepEqual(result, { status: 'created', loanId: '99' });
  assert.deepEqual(fixture.calls.map(({ sql }) => sql).filter((sql) =>
    ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)), ['BEGIN', 'COMMIT']);
  assert.deepEqual(statements(fixture, 'INSERT INTO loans')[0].params,
    ['10', '20', '2', '2026-12-03', 'good', null, 'student', '10-А']);
  assert.equal(statements(fixture, 'INSERT INTO loan_status_events').length, 1);
  assert.equal(statements(fixture, 'INSERT INTO book_copy_events').length, 1);
  assert.equal(statements(fixture, 'UPDATE processed_requests').length, 1);
  assert.equal(fixture.released, true);
});

test('repeating the same request returns the original loan without creating another', async () => {
  const fixture = issueFixture({ repeated: true });
  const result = await fixture.repository.issueLoan(input);

  assert.deepEqual(result, { status: 'repeated', loanId: '99' });
  assert.equal(statements(fixture, 'INSERT INTO loans').length, 0);
  assert.equal(statements(fixture, 'INSERT INTO loan_status_events').length, 0);
  assert.equal(statements(fixture, 'COMMIT').length, 1);
  assert.equal(fixture.released, true);
});

for (const [name, options, expected] of [
  ['stale reader version', { reader: { version: '2' } }, 'state_changed'],
  ['archived reader', { reader: { archived_at: '2026-11-01' } }, 'reader_archived'],
  ['expired student ticket', { reader: { ticket_expires_on: '2026-11-02' } }, 'ticket_expired'],
  ['employment ending today', { reader: { category: 'employee', employment_ended_on: '2026-11-03' } }, 'employment_ended'],
  ['blocked reader', { blocked: true }, 'reader_blocked'],
  ['stale copy version', { copy: { version: '2' } }, 'state_changed'],
  ['archived book', { copy: { book_archived_at: '2026-11-01' } }, 'book_archived'],
  ['lost copy', { copy: { is_lost: true } }, 'copy_lost'],
  ['damaged copy', { copy: { condition: 'damaged' } }, 'copy_condition_unavailable'],
  ['temporarily unavailable copy', { copy: { is_temporarily_unavailable: true } }, 'copy_temporarily_unavailable'],
  ['already issued copy', { onLoan: true }, 'copy_on_loan'],
]) {
  test(`issuing rejects ${name} without saving a loan`, async () => {
    const fixture = issueFixture(options);
    assert.deepEqual(await fixture.repository.issueLoan(input), { status: expected });
    assert.equal(statements(fixture, 'ROLLBACK').length, 1);
    assert.equal(statements(fixture, 'INSERT INTO loans').length, 0);
    assert.equal(fixture.released, true);
  });
}

test('student ticket expiration limits the actual return date at the boundary', async () => {
  const fixture = issueFixture({ reader: { ticket_expires_on: '2026-11-10' } });
  assert.equal((await fixture.repository.issueLoan(input)).status, 'created');
  assert.equal(statements(fixture, 'INSERT INTO loans')[0].params[3], '2026-11-10');
});

test('custom return date is accepted for a textbook and rejected for other editions', async () => {
  const requested = { ...input, dueDate: '2027-01-15' };
  const textbook = issueFixture({ textbook: true, reader: { category: 'employee' } });
  assert.equal((await textbook.repository.issueLoan(requested)).status, 'created');
  assert.equal(statements(textbook, 'INSERT INTO loans')[0].params[3], '2027-01-15');

  const ordinary = issueFixture();
  assert.deepEqual(await ordinary.repository.issueLoan(requested),
    { status: 'custom_due_date_not_allowed' });
  assert.equal(statements(ordinary, 'INSERT INTO loans').length, 0);
  assert.equal(statements(ordinary, 'ROLLBACK').length, 1);
});

test('a database failure rolls back the transaction and releases the connection', async () => {
  const fixture = issueFixture({ failAt: 'INSERT INTO loan_status_events' });
  await assert.rejects(fixture.repository.issueLoan(input), /database failure/);
  assert.equal(statements(fixture, 'ROLLBACK').length, 1);
  assert.equal(statements(fixture, 'COMMIT').length, 0);
  assert.equal(fixture.released, true);
});
