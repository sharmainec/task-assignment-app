CREATE OR REPLACE FUNCTION check_task_assignee_skills(p_task_id INTEGER)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  assignee INTEGER;
BEGIN
  PERFORM raise_unless_read_committed();
  SELECT assignee_id INTO assignee FROM tasks WHERE id = p_task_id FOR NO KEY UPDATE;
  IF assignee IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM developers WHERE id = assignee FOR NO KEY UPDATE;
  PERFORM raise_if_assignee_lacks_skills(p_task_id, assignee);
END;
$$;

CREATE OR REPLACE FUNCTION developer_skills_check_assigned_tasks()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  assigned_task_id INTEGER;
BEGIN
  PERFORM raise_unless_read_committed();
  PERFORM 1 FROM developers WHERE id = OLD.developer_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  FOR assigned_task_id IN
    SELECT id FROM tasks WHERE assignee_id = OLD.developer_id ORDER BY id
  LOOP
    PERFORM raise_if_assignee_lacks_skills(assigned_task_id, OLD.developer_id);
  END LOOP;
  RETURN NULL;
END;
$$;
