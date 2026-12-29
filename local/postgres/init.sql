-- Made-up school data for the local sample. Generated without randomness, so every
-- fresh database holds the same rows. Runs once, when the database is first created.

CREATE TABLE schools (
  id integer PRIMARY KEY,
  name text NOT NULL,
  region text NOT NULL
);
INSERT INTO schools VALUES
  (1, 'Riverside High', 'North'), (2, 'Oak Street Middle', 'North'),
  (3, 'Lakeview Academy', 'South'), (4, 'Hillcrest High', 'South');

CREATE TABLE students (
  id integer PRIMARY KEY,
  full_name text NOT NULL,
  school_id integer NOT NULL REFERENCES schools (id),
  grade_level integer NOT NULL
);
INSERT INTO students
SELECT i,
  (ARRAY['Maya','Noah','Ava','Liam','Zoe','Omar','Ines','Kai','Ruth','Theo','Lena','Marco','Nia'])[1 + i % 13] || ' ' ||
  (ARRAY['Alvarez','Brooks','Chen','Diallo','Evans','Fischer','Garcia','Haddad','Ito','Jensen','Khan'])[1 + i % 11],
  CASE WHEN i % 10 < 4 THEN 1 WHEN i % 10 < 6 THEN 2 WHEN i % 10 < 9 THEN 3 ELSE 4 END,
  9 + (i / 10) % 4
FROM generate_series(1, 600) i;

CREATE TABLE courses (
  id integer PRIMARY KEY,
  title text NOT NULL,
  department text NOT NULL
);
INSERT INTO courses VALUES
  (1, 'Algebra I', 'Math'), (2, 'Geometry', 'Math'), (3, 'Biology', 'Science'), (4, 'Chemistry', 'Science'),
  (5, 'World History', 'Humanities'), (6, 'English 10', 'Humanities'), (7, 'Studio Art', 'Arts');

CREATE TABLE enrollments (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id integer NOT NULL REFERENCES students (id),
  course_id integer NOT NULL REFERENCES courses (id),
  final_score numeric(5, 1) NOT NULL,
  UNIQUE (student_id, course_id)
);
INSERT INTO enrollments (student_id, course_id, final_score)
SELECT s.id, c.id,
  least(100, 52 + (s.id * 17 + c.id * 31) % 45 + s.school_id + CASE c.department WHEN 'Arts' THEN 8 WHEN 'Math' THEN -4 ELSE 0 END)
FROM students s CROSS JOIN courses c
WHERE (s.id + c.id) % 3 <> 0;

CREATE TABLE attendance (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id integer NOT NULL REFERENCES students (id),
  day date NOT NULL,
  status text NOT NULL CHECK (status IN ('present', 'tardy', 'absent')),
  UNIQUE (student_id, day)
);
-- School days from September to mid December 2026, with more absences as winter comes.
INSERT INTO attendance (student_id, day, status)
SELECT s.id, d::date,
  CASE
    WHEN (s.id * 7919 + extract(doy FROM d)::int * 104729) % 100 < 2 + extract(month FROM d)::int - 8 + s.school_id THEN 'absent'
    WHEN (s.id * 6101 + extract(doy FROM d)::int * 3571) % 100 < 5 THEN 'tardy'
    ELSE 'present'
  END
FROM students s CROSS JOIN generate_series('2026-09-01'::timestamp, '2026-12-18', '1 day') d
WHERE extract(isodow FROM d) < 6;

CREATE INDEX ON students (school_id);
CREATE INDEX ON enrollments (course_id);
CREATE INDEX ON attendance (day);
ANALYZE;
