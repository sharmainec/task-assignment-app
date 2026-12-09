import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "../api/client";
import { useCreateTask, useSkills } from "../api/queries";
import { useAnnounce } from "../ui/announce";
import { TaskFields } from "./TaskFields";
import { toCreateBody, validateDraft, type DraftErrors, type TaskDraft } from "./taskDraft";
import styles from "./CreateTaskPage.module.css";

type Problem = { fields: DraftErrors; form?: string };

function hasFieldErrors(errors: DraftErrors): boolean {
  return errors.title !== undefined || errors.skills !== undefined;
}

function problemFrom(error: Error): Problem {
  if (!(error instanceof ApiError)) return { fields: {}, form: "Something went wrong. Try again." };
  if (error.code === "UNKNOWN_SKILL") {
    return { fields: { skills: "Some of the chosen skills no longer exist. The list is updated, so choose again." } };
  }
  if (error.code === "VALIDATION_ERROR") {
    const details = error.details as { issues?: unknown } | undefined;
    const issues = Array.isArray(details?.issues) ? (details.issues as { path: string; message: string }[]) : [];
    const fields: DraftErrors = {};
    const other: string[] = [];
    for (const issue of issues) {
      if (issue.path === "title") fields.title ??= issue.message;
      else if (issue.path.startsWith("skillIds")) fields.skills ??= issue.message;
      else other.push(issue.message);
    }
    if (hasFieldErrors(fields) && other.length === 0) return { fields };
    return { fields, form: other[0] ?? error.message };
  }
  return { fields: {}, form: error.message };
}

export function CreateTaskPage() {
  const navigate = useNavigate();
  const announce = useAnnounce();
  const skills = useSkills();
  const create = useCreateTask();
  const [draft, setDraft] = useState<TaskDraft>({ title: "", skillIds: [] });
  const [problem, setProblem] = useState<Problem>({ fields: {} });
  const [focusRequest, setFocusRequest] = useState(0);
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (focusRequest === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-form-error]')?.focus();
  }, [focusRequest]);

  function edit(next: TaskDraft) {
    const fields = { ...problem.fields };
    if (next.title !== draft.title) delete fields.title;
    if (next.skillIds !== draft.skillIds) delete fields.skills;
    setProblem({ ...problem, fields });
    setDraft(next);
  }

  function fail(next: Problem) {
    setProblem(next);
    setFocusRequest((count) => count + 1);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const fields = validateDraft(draft);
    if (hasFieldErrors(fields)) {
      fail({ fields });
      return;
    }
    submitting.current = true;
    setProblem({ fields: {} });
    announce("");
    create.mutate(toCreateBody(draft), {
      onSuccess: (task) => {
        announce(`Task created: ${task.title}`);
        void navigate("/", { state: { created: task.title } });
      },
      onError: (error) => {
        submitting.current = false;
        if (error instanceof ApiError && error.code === "UNKNOWN_SKILL") {
          const details = error.details as { skillIds?: unknown } | undefined;
          const unknown: unknown[] = Array.isArray(details?.skillIds) ? details.skillIds : [];
          setDraft((current) => ({ ...current, skillIds: current.skillIds.filter((id) => !unknown.includes(id)) }));
        }
        fail(problemFrom(error));
      },
    });
  }

  const saving = create.isPending || create.isSuccess;

  return (
    <section className={styles.page}>
      <h1>Create task</h1>
      <form ref={formRef} className={styles.card} onSubmit={onSubmit} noValidate>
        {problem.form && (
          <div role="alert" tabIndex={-1} data-form-error className={styles.formError}>
            {problem.form}
          </div>
        )}
        <TaskFields
          value={draft}
          onChange={edit}
          errors={problem.fields}
          skills={skills.data}
          skillsFailed={skills.isError}
          onRetrySkills={() => void skills.refetch()}
        />
        <div className={styles.actions}>
          <Link to="/" className={styles.secondaryButton}>
            Cancel
          </Link>
          <button type="submit" className={styles.primaryButton} aria-disabled={saving}>
            {saving ? "Saving…" : "Save task"}
          </button>
        </div>
      </form>
    </section>
  );
}
