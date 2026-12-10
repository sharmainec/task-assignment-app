ALTER TABLE tasks
  ADD COLUMN parent_id INTEGER REFERENCES tasks (id) ON DELETE CASCADE,
  ADD CONSTRAINT tasks_parent_precedes_child CHECK (parent_id < id);

CREATE INDEX idx_tasks_parent_id ON tasks (parent_id);

CREATE FUNCTION raise_unless_read_committed_for(p_constraint TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  isolation TEXT := current_setting('transaction_isolation');
BEGIN
  IF isolation <> 'read committed' THEN
    RAISE EXCEPTION 'The rule % requires READ COMMITTED, but this transaction is %', p_constraint, upper(isolation)
      USING ERRCODE = 'feature_not_supported',
            CONSTRAINT = p_constraint,
            TABLE = 'tasks',
            HINT = 'Run this transaction at READ COMMITTED isolation.';
  END IF;
END;
$$;

CREATE FUNCTION tasks_check_subtasks_done()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  unfinished INTEGER[];
BEGIN
  PERFORM raise_unless_read_committed_for('task_done_requires_subtasks_done');
  SELECT array_agg(id ORDER BY id)
  INTO unfinished
  FROM tasks
  WHERE parent_id = NEW.id
    AND status <> 'Done';

  IF unfinished IS NOT NULL THEN
    RAISE EXCEPTION 'Task % cannot be Done while subtask(s) % are not Done',
      NEW.id, array_to_string(unfinished, ', ')
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'task_done_requires_subtasks_done',
            TABLE = 'tasks',
            DETAIL = format('subtask_ids=%s', array_to_string(unfinished, ','));
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION tasks_check_parent_not_done()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status task_status;
BEGIN
  PERFORM raise_unless_read_committed_for('subtask_reopen_requires_parent_not_done');
  SELECT status INTO parent_status FROM tasks WHERE id = NEW.parent_id FOR SHARE;

  IF parent_status = 'Done' THEN
    RAISE EXCEPTION 'Task % cannot be % while its parent task % is Done', NEW.id, NEW.status, NEW.parent_id
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'subtask_reopen_requires_parent_not_done',
            TABLE = 'tasks',
            DETAIL = format('parent_id=%s', NEW.parent_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER task_done_requires_subtasks_done
AFTER UPDATE OF status ON tasks
FOR EACH ROW
WHEN (NEW.status = 'Done' AND OLD.status <> 'Done')
EXECUTE FUNCTION tasks_check_subtasks_done();

CREATE TRIGGER subtask_reopen_requires_parent_not_done_on_insert
AFTER INSERT ON tasks
FOR EACH ROW
WHEN (NEW.parent_id IS NOT NULL AND NEW.status <> 'Done')
EXECUTE FUNCTION tasks_check_parent_not_done();

CREATE TRIGGER subtask_reopen_requires_parent_not_done_on_update
AFTER UPDATE OF status, parent_id ON tasks
FOR EACH ROW
WHEN (
  NEW.parent_id IS NOT NULL
  AND NEW.status <> 'Done'
  AND (OLD.status = 'Done' OR OLD.parent_id IS DISTINCT FROM NEW.parent_id)
)
EXECUTE FUNCTION tasks_check_parent_not_done();
