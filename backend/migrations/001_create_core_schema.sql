CREATE TYPE task_status AS ENUM ('To-do', 'In Progress', 'Done');

CREATE TABLE skills (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE CHECK (name ~ '[^[:space:]]')
);

CREATE TABLE developers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE CHECK (name ~ '[^[:space:]]')
);

CREATE TABLE developer_skills (
  developer_id INTEGER NOT NULL REFERENCES developers (id) ON DELETE CASCADE,
  skill_id INTEGER NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
  PRIMARY KEY (developer_id, skill_id)
);

CREATE INDEX idx_developer_skills_skill_id ON developer_skills (skill_id);

CREATE TABLE tasks (
  id SERIAL PRIMARY KEY,
  title VARCHAR(500) NOT NULL CHECK (title ~ '[^[:space:]]'),
  status task_status NOT NULL DEFAULT 'To-do',
  assignee_id INTEGER REFERENCES developers (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tasks_assignee_id ON tasks (assignee_id);

CREATE TABLE task_skills (
  task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  skill_id INTEGER NOT NULL REFERENCES skills (id) ON DELETE RESTRICT,
  PRIMARY KEY (task_id, skill_id)
);

CREATE INDEX idx_task_skills_skill_id ON task_skills (skill_id);