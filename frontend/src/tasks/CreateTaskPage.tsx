import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "../api/client";
import { useCreateTask, useSkills } from "../api/queries";
import type { TaskTree } from "../api/types";
import { useAnnounce } from "../ui/announce";
import { TaskDraftEditor } from "./TaskDraftEditor";
import {
  MAX_TASKS_PER_SAVE,
  addSubtask,
  allDrafts,
  countDrafts,
  locateIssue,
  newDraft,
  removeDraft,
  toCreateBody,
  updateDraft,
  validateTree,
  type DraftField,
  type TaskDraft,
  type TreeErrors,
} from "./taskDraft";
import styles from "./CreateTaskPage.module.css";

type Problem = { fields: TreeErrors; form?: string };

type FocusTarget = { selector: string } | undefined;

const UNKNOWN_SKILL_MESSAGE = "Some of the chosen skills no longer exist. The list is updated, so choose again.";

type Issue = { path?: unknown; message: string };

function isIssue(value: unknown): value is Issue {
  return typeof value === "object" && value !== null && "message" in value && typeof value.message === "string";
}

function problemFrom(error: Error, draft: TaskDraft): Problem {
  if (!(error instanceof ApiError)) return { fields: {}, form: "Something went wrong. Try again." };
  if (error.code === "UNKNOWN_SKILL") {
    const details = error.details as { skillIds?: unknown } | undefined;
    const unknown: unknown[] = Array.isArray(details?.skillIds) ? details.skillIds : [];
    const fields: TreeErrors = {};
    for (const each of allDrafts(draft)) {
      if (each.skillIds.some((id) => unknown.includes(id))) fields[each.key] = { skills: UNKNOWN_SKILL_MESSAGE };
    }
    return Object.keys(fields).length > 0 ? { fields } : { fields, form: UNKNOWN_SKILL_MESSAGE };
  }
  if (error.code === "VALIDATION_ERROR") {
    const details = error.details as { issues?: unknown } | undefined;
    const issues: unknown[] = Array.isArray(details?.issues) ? details.issues : [];
    const fields: TreeErrors = {};
    const other: string[] = [];
    for (const issue of issues.filter(isIssue)) {
      const { key, field } = locateIssue(draft, typeof issue.path === "string" ? issue.path : "");
      if (field) fields[key] = { [field]: issue.message, ...fields[key] };
      else other.push(issue.message);
    }
    if (Object.keys(fields).length > 0 && other.length === 0) return { fields };
    return { fields, form: other[0] ?? error.message };
  }
  return { fields: {}, form: error.message };
}

function countSubtasks(task: TaskTree): number {
  return task.subtasks.reduce((total, subtask) => total + 1 + countSubtasks(subtask), 0);
}

function createdLabel(task: TaskTree): string {
  const subtasks = countSubtasks(task);
  if (subtasks === 0) return task.title;
  return `${task.title}, with ${subtasks} ${subtasks === 1 ? "subtask" : "subtasks"}`;
}

export function CreateTaskPage() {
  const navigate = useNavigate();
  const announce = useAnnounce();
  const skills = useSkills();
  const create = useCreateTask();
  const [draft, setDraft] = useState<TaskDraft>(newDraft);
  const [problem, setProblem] = useState<Problem>({ fields: {} });
  const [focusTarget, setFocusTarget] = useState<FocusTarget>();
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!focusTarget) return;
    formRef.current?.querySelector<HTMLElement>(focusTarget.selector)?.focus();
  }, [focusTarget]);

  function edit(key: number, next: TaskDraft, field: DraftField) {
    const remaining = { ...problem.fields[key] };
    delete remaining[field];
    setProblem({ ...problem, fields: { ...problem.fields, [key]: remaining } });
    setDraft((current) => updateDraft(current, key, () => next));
  }

  function add(parentKey: number) {
    const subtask = newDraft();
    setDraft((current) => addSubtask(current, parentKey, subtask));
    setFocusTarget({ selector: `[data-draft-key="${subtask.key}"] input[type="text"]` });
  }

  function remove(key: number) {
    const parent = allDrafts(draft).find((each) => each.subtasks.some((subtask) => subtask.key === key));
    setDraft((current) => removeDraft(current, key));
    if (parent) setFocusTarget({ selector: `[data-add-for="${parent.key}"]` });
  }

  function fail(next: Problem) {
    setProblem(next);
    setFocusTarget({ selector: '[aria-invalid="true"], [data-form-error]' });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const fields = validateTree(draft);
    if (Object.keys(fields).length > 0) {
      fail({ fields });
      return;
    }
    submitting.current = true;
    setProblem({ fields: {} });
    announce(allDrafts(draft).some((each) => each.skillIds.length === 0) ? "Saving and identifying skills…" : "");
    create.mutate(toCreateBody(draft), {
      onSuccess: (task) => {
        const label = createdLabel(task);
        announce(`Task created: ${label}`);
        void navigate("/", { state: { created: label } });
      },
      onError: (error) => {
        submitting.current = false;
        const next = problemFrom(error, draft);
        if (error instanceof ApiError && error.code === "UNKNOWN_SKILL") {
          const details = error.details as { skillIds?: unknown } | undefined;
          const unknown: unknown[] = Array.isArray(details?.skillIds) ? details.skillIds : [];
          setDraft((current) =>
            allDrafts(current).reduce(
              (tree, each) =>
                updateDraft(tree, each.key, (node) => ({ ...node, skillIds: node.skillIds.filter((id) => !unknown.includes(id)) })),
              current,
            ),
          );
        }
        fail(next);
      },
    });
  }

  const saving = create.isPending || create.isSuccess;

  return (
    <section className={styles.page}>
      <h1>Create Task(s)</h1>
      <form ref={formRef} className={styles.card} onSubmit={onSubmit} noValidate>
        {problem.form && (
          <div role="alert" tabIndex={-1} data-form-error className={styles.formError}>
            {problem.form}
          </div>
        )}
        <TaskDraftEditor
          draft={draft}
          number="1"
          depth={0}
          canAddMore={countDrafts(draft) < MAX_TASKS_PER_SAVE}
          errors={problem.fields}
          skills={skills.data}
          skillsFailed={skills.isError}
          onRetrySkills={() => void skills.refetch()}
          onEdit={edit}
          onAdd={add}
          onRemove={remove}
          locked={saving}
        />
        <div className={styles.actions}>
          <Link
            to="/"
            className={styles.secondaryButton}
            aria-disabled={saving}
            onClick={(event) => {
              if (saving) event.preventDefault();
            }}
          >
            Cancel
          </Link>
          <button type="submit" className={styles.primaryButton} aria-disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </section>
  );
}
