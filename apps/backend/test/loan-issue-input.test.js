import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateLoanIssue } from '../src/modules/loans/loan-input.js';

test('issue input accepts numeric identifiers, versions and a real leap-day date', () => {
  assert.deepEqual(validateLoanIssue({
    readerId: 1, copyId: '2', readerVersion: 1, copyVersion: '3',
    dueDate: '2028-02-29',
  }), {
    readerId: '1', copyId: '2', readerVersion: '1', copyVersion: '3',
    dueDate: '2028-02-29',
  });
});

test('issue input rejects an invalid reader or copy identifier with field diagnostics', () => {
  for (const [readerId, copyId, field] of [
    ['0', '2', 'readerId'], ['-1', '2', 'readerId'],
    ['text', '2', 'readerId'], ['1', '0', 'copyId'],
    ['1', '2.5', 'copyId'],
  ]) {
    assert.throws(() => validateLoanIssue({ readerId, copyId }),
      (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details?.fields?.[field]));
  }
});

test('issue input rejects stale or malformed version values before writing', () => {
  for (const field of ['readerVersion', 'copyVersion']) {
    assert.throws(() => validateLoanIssue({ readerId: '1', copyId: '2', [field]: '0' }),
      (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details?.fields?.[field]));
  }
});

test('issue input rejects impossible or malformed dates and does not invent a custom term', () => {
  for (const dueDate of ['2027-02-29', '2026-13-01', '2026-11-31', '29.02.2028']) {
    assert.throws(() => validateLoanIssue({ readerId: '1', copyId: '2', dueDate }),
      (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details?.fields?.dueDate));
  }
  assert.equal(validateLoanIssue({ readerId: '1', copyId: '2' }).dueDate, null);
});
