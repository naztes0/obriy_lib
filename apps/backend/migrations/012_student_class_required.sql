-- Every student must belong to a class; the development database is rebuilt before applying this rule.
ALTER TABLE reader_personal_data
  ADD CONSTRAINT reader_student_class_required
  CHECK (category <> 'student' OR class_id IS NOT NULL);
