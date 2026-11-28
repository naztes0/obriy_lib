import { useCallback, useState } from 'react';
import api from '../api/client.js';
import { useSubmit } from '../lib/hooks.js';
import { Button, ErrorBox, Field, Modal } from './ui.jsx';

export default function EmploymentEndModal({ reader, onClose, onDone }) {
  const [date, setDate] = useState(reader.employmentEndedOn ?? '');
  const action = useCallback(
    () => api.patch(`/api/v1/readers/${reader.id}/employment-end`, {
      version: reader.version,
      employmentEndedOn: date || null,
    }),
    [reader.id, reader.version, date],
  );
  const { submit, busy, error } = useSubmit(action);

  return (
    <Modal title="Дата завершення роботи в ліцеї" onClose={onClose} busy={busy}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        const result = await submit();
        if (result) onDone(result.data);
      }}>
        <p>Після зазначеної дати читачеві не можна оформити нову видачу або продовжити строк. Зміна дати зберігається в аудиті.</p>
        <ErrorBox error={error} />
        <Field label="Дата звільнення" error={error?.fields?.employmentEndedOn} hint="Очистіть поле, якщо дату зазначено помилково.">
          {(id) => <input id={id} type="date" value={date} onChange={(event) => setDate(event.target.value)} />}
        </Field>
        <div className="modal__foot">
          <Button onClick={onClose} disabled={busy}>Скасувати</Button>
          <Button type="submit" variant="primary" busy={busy} disabled={date === (reader.employmentEndedOn ?? '')}>Зберегти дату</Button>
        </div>
      </form>
    </Modal>
  );
}
