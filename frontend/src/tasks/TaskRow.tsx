import { useId, useState, type ChangeEvent, type CSSProperties } from "react";
import { ApiError } from "../api/client";
import { useUpdateTask } from "../api/queries";
import { TASK_STATUSES, type Developer, type Task, type TaskChange, type TaskStatus } from "../api/types";
import { SkillChips } from "../ui/SkillChips";
import { assigneeOptions } from "./eligibility";
import styles from "./TaskListPage.module.css";

type Props = {
  task: Task;
  depth: number;
  parent: Task | undefined;
  developers: Developer[] | undefined;
  onReport: (change: string | undefined) => void;
};

function describeSaved(change: TaskChange, saved: Task): string {
  if ("status" in change) return `${saved.title} is now ${saved.status}`;
  return saved.assignee ? `${saved.assignee.name} is now assigned to ${saved.title}` : `${saved.title} is now unassigned`;
}

function refusalMessage(error: Error, change: TaskChange, developers: Developer[] | undefined): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  if (error.code === "SKILL_MISMATCH" && "assigneeId" in change) {
    const name = developers?.find((developer) => developer.id === change.assigneeId)?.name ?? "That developer";
    const details = error.details as { missingSkills?: unknown } | undefined;
    const missing = Array.isArray(details?.missingSkills) ? details.missingSkills.join(", ") : "a required skill";
    return `${name} is missing ${missing}. Pick someone else.`;
  }
  if (error.code === "SUBTASKS_NOT_DONE") {
    const details = error.details as { subtaskIds?: unknown } | undefined;
    const count = Array.isArray(details?.subtaskIds) ? details.subtaskIds.length : 0;
    if (count === 1) return "Finish its unfinished subtask first.";
    return count > 1 ? `Finish its ${count} unfinished subtasks first.` : "Finish its subtasks first.";
  }
  if (error.code === "PARENT_TASK_DONE") return "Its parent task is Done. Reopen the parent first.";
  if (error.code === "UNKNOWN_DEVELOPER") return "That developer no longer exists. Pick someone else.";
  if (error.code === "NOT_FOUND") return "This task no longer exists. Reload the page.";
  return error.message;
}

export function TaskRow({ task, depth, parent, developers, onReport }: Props) {
  const update = useUpdateTask();
  const errorId = useId();
  const [pending, setPending] = useState<TaskChange>();
  const saving = pending !== undefined;
  const failed = !saving && update.isError ? update.variables.change : undefined;

  const status = pending && "status" in pending ? pending.status : task.status;
  const assigneeId = pending && "assigneeId" in pending ? pending.assigneeId : (task.assignee?.id ?? null);
  const options = developers ? assigneeOptions(developers, task.skills, task.assignee) : task.assignee ? [task.assignee] : [];

  function save(change: TaskChange) {
    if (saving) return;
    setPending(change);
    update.mutate(
      { id: task.id, change },
      {
        onSuccess: (saved) => onReport(describeSaved(change, saved)),
        onError: () => onReport(undefined),
        onSettled: () => setPending(undefined),
      },
    );
  }

  function onStatusChange(event: ChangeEvent<HTMLSelectElement>) {
    const next = event.target.value as TaskStatus;
    if (next !== task.status) save({ status: next });
  }

  function onAssigneeChange(event: ChangeEvent<HTMLSelectElement>) {
    if (!developers) return;
    const next = event.target.value === "" ? null : Number(event.target.value);
    if (next !== (task.assignee?.id ?? null)) save({ assigneeId: next });
  }

  const message = failed && update.error ? refusalMessage(update.error, failed, developers) : undefined;
  const statusError = failed && "status" in failed ? message : undefined;
  const assigneeError = failed && "assigneeId" in failed ? message : undefined;

  return (
    <tr role="row" className={styles.row} style={{ "--depth": depth } as CSSProperties} aria-busy={saving}>
      <td role="cell" className={styles.title}>
        <span className={parent ? `${styles.titleText} ${styles.subtask}` : styles.titleText}>
          {task.title}
          {parent && <span className="visually-hidden">, subtask of {parent.title}</span>}
        </span>
      </td>
      <td role="cell" data-label="Skills">
        <SkillChips skills={task.skills} identified={task.skillSource === "llm"} />
      </td>
      <td role="cell" data-label="Status">
        <div className={styles.field}>
          <select
            className={styles.select}
            aria-label="Status"
            value={status}
            onChange={onStatusChange}
            aria-disabled={saving}
            aria-invalid={statusError !== undefined}
            aria-describedby={statusError ? errorId : undefined}
          >
            {TASK_STATUSES.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          {statusError && (
            <p id={errorId} role="alert" className={styles.error}>
              {statusError}
            </p>
          )}
        </div>
      </td>
      <td role="cell" data-label="Assignee">
        <div className={styles.field}>
          <select
            className={styles.select}
            aria-label="Assignee"
            value={assigneeId === null ? "" : String(assigneeId)}
            onChange={onAssigneeChange}
            aria-disabled={saving || !developers}
            aria-invalid={assigneeError !== undefined}
            aria-describedby={assigneeError ? errorId : undefined}
          >
            <option value="">Unassigned</option>
            {options.map((developer) => (
              <option key={developer.id} value={developer.id}>
                {developer.name}
              </option>
            ))}
          </select>
          {assigneeError && (
            <p id={errorId} role="alert" className={styles.error}>
              {assigneeError}
            </p>
          )}
        </div>
        <span role="status" className="visually-hidden">
          {saving ? "Saving" : ""}
        </span>
      </td>
    </tr>
  );
}
