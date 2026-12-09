CREATE FUNCTION raise_unless_read_committed()
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  isolation TEXT := current_setting('transaction_isolation');
BEGIN
  IF isolation <> 'read committed' THEN
    RAISE EXCEPTION 'The assignee skill rule requires READ COMMITTED, but this transaction is %', upper(isolation)
      USING ERRCODE = 'feature_not_supported',
            CONSTRAINT = 'task_assignee_has_required_skills',
            TABLE = 'tasks',
            HINT = 'Run this transaction at READ COMMITTED isolation.';
  END IF;
END;
$$;

CREATE FUNCTION raise_if_assignee_lacks_skills(p_task_id INTEGER, p_developer_id INTEGER)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  missing TEXT[];
BEGIN
  SELECT array_agg(s.name ORDER BY s.name)
  INTO missing
  FROM task_skills ts
  JOIN skills s ON s.id = ts.skill_id
  WHERE ts.task_id = p_task_id
    AND NOT EXISTS (
      SELECT 1
      FROM developer_skills ds
      WHERE ds.developer_id = p_developer_id
        AND ds.skill_id = ts.skill_id
    );

  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Developer % cannot be assigned task %: missing required skill(s) %',
      p_developer_id, p_task_id, array_to_string(missing, ', ')
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'task_assignee_has_required_skills',
            TABLE = 'tasks',
            DETAIL = format('missing_skills=%s', array_to_string(missing, ','));
  END IF;
END;
$$;

CREATE FUNCTION check_task_assignee_skills(p_task_id INTEGER)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  assignee INTEGER;
BEGIN
  PERFORM raise_unless_read_committed();
  SELECT assignee_id INTO assignee FROM tasks WHERE id = p_task_id FOR UPDATE;
  IF assignee IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM developers WHERE id = assignee FOR UPDATE;
  PERFORM raise_if_assignee_lacks_skills(p_task_id, assignee);
END;
$$;

CREATE FUNCTION tasks_check_assignee_skills()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM check_task_assignee_skills(NEW.id);
  RETURN NULL;
END;
$$;

CREATE FUNCTION task_skills_check_assignee_skills()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM check_task_assignee_skills(NEW.task_id);
  RETURN NULL;
END;
$$;

CREATE FUNCTION developer_skills_check_assigned_tasks()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  assigned_task_id INTEGER;
BEGIN
  PERFORM raise_unless_read_committed();
  PERFORM 1 FROM developers WHERE id = OLD.developer_id FOR UPDATE;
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

CREATE CONSTRAINT TRIGGER task_assignee_has_required_skills
AFTER INSERT OR UPDATE OF assignee_id ON tasks
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW.assignee_id IS NOT NULL)
EXECUTE FUNCTION tasks_check_assignee_skills();

CREATE CONSTRAINT TRIGGER task_assignee_has_required_skills
AFTER INSERT OR UPDATE ON task_skills
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION task_skills_check_assignee_skills();

CREATE CONSTRAINT TRIGGER task_assignee_has_required_skills
AFTER DELETE OR UPDATE ON developer_skills
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION developer_skills_check_assigned_tasks();
