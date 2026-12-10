CREATE TYPE skill_source AS ENUM ('user', 'llm');

ALTER TABLE tasks
  ADD COLUMN skill_source skill_source NOT NULL DEFAULT 'user';

ALTER TABLE skills
  ADD COLUMN description VARCHAR(300) CHECK (description ~ '[^[:space:]]');

UPDATE skills
SET description = seed.description
FROM (
  VALUES
    ('Frontend', 'User interface work in the browser: pages, layout, forms, styling and client-side behaviour.'),
    ('Backend', 'Server work: APIs, databases, authentication, logging, storage and background jobs.')
) AS seed (name, description)
WHERE skills.name = seed.name;
