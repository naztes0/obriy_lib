import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateIdempotencyKey, validateLoanIssue } from '../src/modules/loans/loan-input.js';
import { LoanService } from '../src/modules/loans/loan-service.js';

// Б1 із таблиці 1 звіту ЛР5. Кожен випадок змінює лише зазначене поле.
const baseInput = {
  readerId: '4',
  copyId: '8',
  readerVersion: '1',
  copyVersion: '1',
  dueDate: null,
};

function inputWith(changes = {}, omitted = []) {
  const input = { ...baseInput, ...changes };
  for (const field of omitted) delete input[field];
  return input;
}

function expectValidationError(input, field) {
  assert.throws(
    () => validateLoanIssue(input),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.deepEqual(Object.keys(error.details?.fields ?? {}), [field]);
      return true;
    },
  );
}

const inputCases = [
  ['U01', baseInput, baseInput],
  ['U02', inputWith({ readerId: 1 }), { ...baseInput, readerId: '1' }],
  ['U03', inputWith({ copyId: 1 }), { ...baseInput, copyId: '1' }],
  ['U04', inputWith({ dueDate: '2026-12-29' }), { ...baseInput, dueDate: '2026-12-29' }],
  ['U05', inputWith({ dueDate: '2028-02-29' }), { ...baseInput, dueDate: '2028-02-29' }],
];
for (const [id, input, expected] of inputCases) {
  test(`${id} validateLoanIssue accepts the specified valid input`, () => {
    assert.deepEqual(validateLoanIssue(input), expected);
  });
}

const invalidInputCases = [
  ['U06', inputWith({}, ['readerId']), 'readerId'],
  ['U07', inputWith({ readerId: 0 }), 'readerId'],
  ['U08', inputWith({ readerId: 'text' }), 'readerId'],
  ['U09', inputWith({}, ['copyId']), 'copyId'],
  ['U10', inputWith({ copyId: 0 }), 'copyId'],
  ['U11', inputWith({ copyId: 'text' }), 'copyId'],
  ['U12', null, 'body'],
  ['U13', inputWith({ dueDate: '2026-13-01' }), 'dueDate'],
  ['U14', inputWith({ dueDate: '29.11.2026' }), 'dueDate'],
  ['U15', inputWith({ dueDate: '2026-02-29' }), 'dueDate'],
  ['U16', inputWith({ readerVersion: 0 }), 'readerVersion'],
  ['U17', inputWith({ copyVersion: 'text' }), 'copyVersion'],
];
for (const [id, input, field] of invalidInputCases) {
  test(`${id} validateLoanIssue rejects only ${field}`, () => {
    expectValidationError(input, field);
  });
}

const validKeys = [
  ['U18', 'a'],
  ['U19', 'aa'],
  ['U20', 'a'.repeat(64)],
  ['U21', 'a'.repeat(127)],
  ['U22', 'a'.repeat(128)],
];
for (const [id, key] of validKeys) {
  test(`${id} validateIdempotencyKey accepts ${key.length} characters`, () => {
    assert.equal(validateIdempotencyKey(key), key);
  });
}

const invalidKeys = [
  ['U23', ' '],
  ['U24', undefined],
  ['U25', 'a'.repeat(129)],
];
for (const [id, key] of invalidKeys) {
  test(`${id} validateIdempotencyKey rejects invalid input`, () => {
    assert.throws(
      () => validateIdempotencyKey(key),
      (error) => error.status === 400 && error.code === 'INVALID_IDEMPOTENCY_KEY',
    );
  });
}

// Б2 із таблиці 1: фіксований час, виконавець і відповідь репозиторію.
const actor = { id: '1', role: 'manager' };
const serviceInput = { readerId: '4', copyId: '8' };
const requestKey = 'lab5-ok';
const now = () => new Date('2026-11-29T10:00:00.000Z');

test('U26 LoanService.issueLoan passes the complete command and returns loan 20', async () => {
  let received;
  let lookedUp;
  const service = new LoanService({
    issueLoan: async (command) => {
      received = command;
      return { status: 'created', loanId: '20' };
    },
    findById: async (id) => {
      lookedUp = id;
      return { id: '20', status: 'issued' };
    },
  }, { now });

  const loan = await service.issueLoan(serviceInput, actor, requestKey);
  assert.deepEqual(received, {
    readerId: '4', copyId: '8', dueDate: null,
    issueDate: '2026-11-29', defaultDueDate: '2026-12-29',
    actorId: '1', requestKey: 'lab5-ok',
  });
  assert.equal(lookedUp, '20');
  assert.deepEqual(loan, { id: '20', status: 'issued' });
});

const serviceErrors = [
  ['U27', 'reader_not_found', 404, 'READER_NOT_FOUND'],
  ['U28', 'reader_archived', 422, 'READER_ARCHIVED'],
  ['U29', 'ticket_expired', 422, 'READER_TICKET_EXPIRED'],
  ['U30', 'employment_ended', 422, 'READER_EMPLOYMENT_ENDED'],
  ['U31', 'reader_blocked', 422, 'READER_BLOCKED'],
  ['U32', 'copy_not_found', 404, 'COPY_NOT_FOUND'],
  ['U33', 'book_archived', 422, 'BOOK_ARCHIVED'],
  ['U34', 'copy_archived', 422, 'COPY_ARCHIVED'],
  ['U35', 'copy_lost', 422, 'COPY_LOST'],
  ['U36', 'copy_temporarily_unavailable', 422, 'COPY_TEMPORARILY_UNAVAILABLE'],
  ['U37', 'copy_condition_unavailable', 422, 'COPY_CONDITION_UNAVAILABLE'],
  ['U38', 'copy_on_loan', 409, 'COPY_ALREADY_ON_LOAN'],
  ['U39', 'state_changed', 409, 'VERSION_CONFLICT'],
  ['U40', 'custom_due_date_not_allowed', 422, 'CUSTOM_DUE_DATE_NOT_ALLOWED'],
  ['U41', 'invalid_due_date', 422, 'INVALID_DUE_DATE'],
];
for (const [id, status, httpStatus, code] of serviceErrors) {
  test(`${id} LoanService.issueLoan maps ${status} to ${code}`, async () => {
    let findByIdCalled = false;
    const service = new LoanService({
      issueLoan: async () => ({ status }),
      findById: async () => { findByIdCalled = true; return null; },
    }, { now });
    await assert.rejects(
      service.issueLoan(serviceInput, actor, requestKey),
      (error) => error.status === httpStatus && error.code === code,
    );
    assert.equal(findByIdCalled, false);
  });
}

test('U42 LoanService.issueLoan returns the original loan for a repeated request', async () => {
  let calls = 0;
  let lookedUp;
  const service = new LoanService({
    issueLoan: async () => { calls += 1; return { status: 'repeated', loanId: '20' }; },
    findById: async (id) => { lookedUp = id; return { id: '20', status: 'issued' }; },
  }, { now });
  const loan = await service.issueLoan(serviceInput, actor, requestKey);
  assert.equal(calls, 1);
  assert.equal(lookedUp, '20');
  assert.deepEqual(loan, { id: '20', status: 'issued' });
});
