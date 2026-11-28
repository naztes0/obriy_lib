import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderService } from '../src/modules/readers/reader-service.js';

const librarian = { id: '2', role: 'librarian' };
const manager = { id: '1', role: 'manager' };

function reader(overrides = {}) {
  return {
    id: '10',
    fullName: 'Іваненко Іван Іванович',
    category: 'student',
    schoolClass: { id: '3', name: '10-А' },
    phone: '+380501234567',
    address: null,
    ticketNumber: 'T-10',
    ticketType: 'existing',
    ticketIssuedOn: null,
    ticketExpiresOn: '2027-06-30',
    employmentEndedOn: null,
    isArchived: false,
    isBlocked: false,
    version: '1',
    currentLoans: [],
    loanHistory: [],
    ...overrides,
  };
}

test('reader list combines search, archive filter and pagination', async () => {
  let received;
  const service = new ReaderService({
    listReaders: async (query) => {
      received = query;
      return { readers: [{ id: '1' }], totalItems: 26 };
    },
  });

  const result = await service.listReaders(
    new URLSearchParams({ q: ' Іван ', archived: 'all', page: '2', pageSize: '25' }),
  );

  assert.deepEqual(received, {
    query: 'Іван',
    archived: 'all',
    pageSize: 25,
    offset: 25,
  });
  assert.equal(result.meta.totalPages, 2);
});

test('electronic ticket PDF reuses the stored ticket data', async () => {
  const ticket = {
    readerId: '10',
    personalDataDeletedAt: null,
    fullName: 'Іваненко Іван Іванович',
    category: 'student',
    className: '11-А',
    ticketNumber: 'E-000042',
    ticketType: 'electronic',
    ticketIssuedOn: '2026-11-10',
    ticketExpiresOn: '2027-06-30',
    isArchived: false,
  };
  let received;
  const service = new ReaderService(
    { findTicketByReaderId: async () => ticket },
    {
      ticketPdf: async (value) => {
        received = value;
        return Buffer.from('%PDF-test');
      },
    },
  );

  const result = await service.getElectronicTicketPdf('10');

  assert.equal(received, ticket);
  assert.equal(result.filename, 'electronic-ticket-E-000042.pdf');
  assert.equal(result.buffer.toString(), '%PDF-test');
});

test('physical, archived and anonymized readers cannot download an electronic ticket', async () => {
  const baseTicket = {
    readerId: '10',
    personalDataDeletedAt: null,
    fullName: 'Іваненко Іван',
    category: 'student',
    className: '11-А',
    ticketNumber: 'T-10',
    ticketType: 'existing',
    ticketIssuedOn: null,
    ticketExpiresOn: '2027-06-30',
    isArchived: false,
  };

  for (const [changes, expectedCode] of [
    [{}, 'ELECTRONIC_TICKET_UNAVAILABLE'],
    [{ ticketType: 'electronic', ticketIssuedOn: '2026-11-10', isArchived: true }, 'READER_ARCHIVED'],
    [{ fullName: null, personalDataDeletedAt: new Date() }, 'READER_PERSONAL_DATA_DELETED'],
  ]) {
    const service = new ReaderService({
      findTicketByReaderId: async () => ({ ...baseTicket, ...changes }),
    });
    await assert.rejects(
      service.getElectronicTicketPdf('10'),
      (error) => error.code === expectedCode,
    );
  }
});

test('reader creation validates a student and passes the actor', async () => {
  let created;
  const repository = {
    findNamesakes: async () => [],
    createReader: async (values, actorId, issuedOn) => {
      created = { values, actorId, issuedOn };
      return { status: 'created', readerId: '10' };
    },
    findById: async () => reader(),
  };
  const service = new ReaderService(repository, {
    now: () => new Date('2026-11-02T10:00:00Z'),
  });

  const result = await service.createReader(
    {
      fullName: '  Іваненко  Іван Іванович ',
      category: 'student',
      classId: '3',
      phone: '+380501234567',
      address: '',
      ticketType: 'existing',
      ticketNumber: ' T-10 ',
      ticketExpiresOn: '2027-06-30',
    },
    librarian,
  );

  assert.equal(created.values.fullName, 'Іваненко Іван Іванович');
  assert.equal(created.values.ticketNumber, 'T-10');
  assert.equal(created.actorId, '2');
  assert.equal(created.issuedOn, '2026-11-02');
  assert.equal(result.id, '10');
});

test('employee cannot have a class or ticket expiration date', async () => {
  const service = new ReaderService({});

  await assert.rejects(
    service.createReader(
      {
        fullName: 'Працівник Ліцею',
        category: 'employee',
        classId: '3',
        phone: '+380501234567',
        ticketType: 'existing',
        ticketNumber: 'EMP-1',
        ticketExpiresOn: '2027-06-30',
      },
      librarian,
    ),
    (error) =>
      error.code === 'VALIDATION_ERROR' &&
      Boolean(error.details.fields.classId) &&
      Boolean(error.details.fields.ticketExpiresOn),
  );
});

test('student requires a class on creation and cannot be removed from it', async () => {
  const service = new ReaderService({
    findById: async () => reader(),
  });
  const newStudent = {
    fullName: 'Іваненко Іван', category: 'student', phone: '+380501234567',
    ticketType: 'existing', ticketNumber: 'T-11', ticketExpiresOn: '2027-06-30',
  };
  await assert.rejects(
    service.createReader(newStudent, librarian),
    (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details.fields.classId),
  );
  await assert.rejects(
    service.updateReader('10', { classId: null, version: '1' }, librarian),
    (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details.fields.classId),
  );
});

test('reader creation requires confirmation when a namesake exists', async () => {
  const match = { id: '8', fullName: 'Іваненко Іван', ticketNumber: 'T-8' };
  const service = new ReaderService({
    findNamesakes: async () => [match],
    createReader: async () => assert.fail('reader must not be created'),
  });

  await assert.rejects(
    service.createReader(
      {
        fullName: 'Іваненко Іван',
        category: 'employee',
        phone: '+380501234567',
        ticketType: 'existing',
        ticketNumber: 'T-9',
      },
      librarian,
    ),
    (error) =>
      error.code === 'NAMESAKE_WARNING' && error.details.matches[0].ticketNumber === 'T-8',
  );
});

test('electronic ticket is accepted only for a student without a supplied number', async () => {
  const service = new ReaderService({});

  await assert.rejects(
    service.createReader(
      {
        fullName: 'Працівник Ліцею',
        category: 'employee',
        phone: '+380501234567',
        ticketType: 'electronic',
      },
      librarian,
    ),
    (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details.fields.ticketType),
  );
});

test('librarian cannot change a ticket number', async () => {
  const service = new ReaderService({ findById: async () => reader() });

  await assert.rejects(
    service.updateReader(
      '10',
      { ticketNumber: 'T-11', confirmTicketNumberChange: true, reason: 'Виправлення' },
      librarian,
    ),
    (error) => error.code === 'ACCESS_DENIED' && error.status === 403,
  );
});

test('manager must confirm a ticket number change and provide a reason', async () => {
  const service = new ReaderService({ findById: async () => reader() });

  await assert.rejects(
    service.updateReader('10', { ticketNumber: 'T-11' }, manager),
    (error) => error.code === 'TICKET_NUMBER_CHANGE_CONFIRMATION_REQUIRED',
  );

  await assert.rejects(
    service.updateReader(
      '10',
      { ticketNumber: 'T-11', confirmTicketNumberChange: true },
      manager,
    ),
    (error) => error.code === 'VALIDATION_ERROR' && Boolean(error.details.fields.reason),
  );
});

test('electronic ticket correction keeps the unified six-digit format', async () => {
  const service = new ReaderService({
    findById: async () =>
      reader({ ticketType: 'electronic', ticketNumber: 'E-000010', ticketIssuedOn: '2026-11-10' }),
  });

  await assert.rejects(
    service.updateReader(
      '10',
      { ticketNumber: 'E-10', confirmTicketNumberChange: true, reason: 'Виправлення' },
      manager,
    ),
    (error) =>
      error.code === 'VALIDATION_ERROR' && Boolean(error.details.fields.ticketNumber),
  );
});

test('ordinary reader fields can be updated by a librarian', async () => {
  let updated;
  const repository = {
    findById: async () => reader({ phone: '+380501111111' }),
    updateReader: async (readerId, values, context) => {
      updated = { readerId, values, context };
      return { status: 'updated' };
    },
  };
  const service = new ReaderService(repository);

  await service.updateReader('10', { phone: '+380502222222' }, librarian);

  assert.equal(updated.values.phone, '+380502222222');
  assert.equal(updated.context.actorId, '2');
});

test('student ticket expiration can be extended while the card is archived', async () => {
  let updated;
  const repository = {
    findById: async () => reader({ isArchived: true }),
    updateReader: async (readerId, values) => {
      updated = { readerId, values };
      return { status: 'updated' };
    },
  };
  const service = new ReaderService(repository);

  await service.updateReader('10', { ticketExpiresOn: '2028-06-30' }, librarian);

  assert.equal(updated.values.ticketExpiresOn, '2028-06-30');
});

test('reader can be archived when the repository confirms there are no open loans', async () => {
  let received;
  const repository = {
    archiveReader: async (readerId, context) => {
      received = { readerId, context };
      return { status: 'archived', readerId };
    },
    findById: async () => reader({ isArchived: true, archiveReason: 'За зверненням' }),
  };
  const service = new ReaderService(repository);

  const result = await service.archiveReader(
    '10',
    { version: '1', reason: ' За зверненням ' },
    librarian,
    'archive-reader-10',
  );

  assert.deepEqual(received, {
    readerId: '10',
    context: {
      version: '1',
      reason: 'За зверненням',
      actorId: '2',
      requestKey: 'archive-reader-10',
    },
  });
  assert.equal(result.isArchived, true);
});

test('reader with an open loan cannot be archived', async () => {
  const service = new ReaderService({
    archiveReader: async () => ({ status: 'open_loans' }),
  });

  await assert.rejects(
    service.archiveReader(
      '10',
      { version: '1', reason: 'За зверненням' },
      librarian,
      'archive-reader-open-loan',
    ),
    (error) => error.code === 'READER_HAS_OPEN_LOANS' && error.status === 422,
  );
});

test('expired student card cannot be restored', async () => {
  const service = new ReaderService({
    restoreReader: async () => ({ status: 'ticket_expired' }),
  });

  await assert.rejects(
    service.restoreReader('10', { version: '2' }, manager, 'restore-expired-reader'),
    (error) => error.code === 'READER_TICKET_EXPIRED' && error.status === 422,
  );
});

test('employment end date can be set for an employee', async () => {
  let received;
  const repository = {
    setEmploymentEnd: async (readerId, context) => {
      received = { readerId, context };
      return { status: 'updated', readerId };
    },
    anonymizeEligibleReaders: async () => [],
    findById: async () =>
      reader({
        category: 'employee',
        schoolClass: null,
        ticketExpiresOn: null,
        employmentEndedOn: '2026-12-01',
        version: '2',
      }),
  };
  const service = new ReaderService(repository, {
    now: () => new Date('2026-11-10T10:00:00.000Z'),
  });

  const result = await service.setEmploymentEnd(
    '10',
    { version: '1', employmentEndedOn: '2026-12-01' },
    librarian,
  );

  assert.deepEqual(received, {
    readerId: '10',
    context: { version: '1', employmentEndedOn: '2026-12-01', actorId: '2' },
  });
  assert.equal(result.employmentEndedOn, '2026-12-01');
});

test('eligible employee is anonymized after employment end is set', async () => {
  const repository = {
    setEmploymentEnd: async () => ({ status: 'updated', readerId: '10' }),
    anonymizeEligibleReaders: async () => [
      { readerId: '10', personalDataDeletedAt: '2026-11-10T10:00:00.000Z' },
    ],
  };
  const service = new ReaderService(repository, {
    now: () => new Date('2026-11-10T10:00:00.000Z'),
  });

  const result = await service.setEmploymentEnd(
    '10',
    { version: '1', employmentEndedOn: '2026-11-10' },
    librarian,
  );

  assert.equal(result.isAnonymized, true);
  assert.equal(result.personalDataDeletedAt, '2026-11-10T10:00:00.000Z');
});

test('student cannot receive an employment end date', async () => {
  const service = new ReaderService({
    setEmploymentEnd: async () => ({ status: 'not_employee' }),
  });

  await assert.rejects(
    service.setEmploymentEnd(
      '10',
      { version: '1', employmentEndedOn: '2026-11-10' },
      librarian,
    ),
    (error) => error.code === 'READER_NOT_EMPLOYEE' && error.status === 422,
  );
});
