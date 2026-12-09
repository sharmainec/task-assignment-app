INSERT INTO skills (name)
VALUES ('Frontend'), ('Backend')
ON CONFLICT (name) DO NOTHING;

INSERT INTO developers (name)
VALUES ('Alice'), ('Bob'), ('Carol'), ('Dave')
ON CONFLICT (name) DO NOTHING;

INSERT INTO developer_skills (developer_id, skill_id)
SELECT d.id, s.id
FROM (
  VALUES
    ('Alice', 'Frontend'),
    ('Bob', 'Backend'),
    ('Carol', 'Frontend'),
    ('Carol', 'Backend'),
    ('Dave', 'Backend')
) AS seed (developer_name, skill_name)
JOIN developers d ON d.name = seed.developer_name
JOIN skills s ON s.name = seed.skill_name
ON CONFLICT DO NOTHING;
