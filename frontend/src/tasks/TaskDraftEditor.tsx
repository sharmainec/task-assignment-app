import type { Skill } from "../api/types";
import { TaskFields } from "./TaskFields";
import { MAX_TASK_DEPTH, type DraftField, type TaskDraft, type TreeErrors } from "./taskDraft";
import styles from "./CreateTaskPage.module.css";

type Props = {
  draft: TaskDraft;
  number: string;
  depth: number;
  canAddMore: boolean;
  errors: TreeErrors;
  skills: Skill[] | undefined;
  skillsFailed: boolean;
  onRetrySkills: () => void;
  onEdit: (key: number, next: TaskDraft, field: DraftField) => void;
  onAdd: (parentKey: number) => void;
  onRemove: (key: number) => void;
  locked?: boolean;
};

export function TaskDraftEditor(props: Props) {
  const { draft, number, depth, canAddMore, errors, onEdit, onAdd, onRemove } = props;
  const name = depth === 0 ? `Task ${number}` : `Subtask ${number}`;
  const canAddSubtask = canAddMore && depth < MAX_TASK_DEPTH - 1;
  const canRemove = depth > 0;

  return (
    <fieldset
      className={depth === 0 ? styles.draft : `${styles.draft} ${styles.subtaskDraft}`}
      data-draft-key={draft.key}
      disabled={depth === 0 ? props.locked : undefined}
    >
      <legend className={styles.draftName}>{name}</legend>
      <TaskFields
        value={draft}
        onChange={(next, field) => onEdit(draft.key, next, field)}
        errors={errors[draft.key] ?? {}}
        skills={props.skills}
        skillsFailed={props.skillsFailed}
        onRetrySkills={props.onRetrySkills}
      />
      {(canAddSubtask || canRemove) && (
        <div className={styles.draftActions}>
          {canAddSubtask && (
            <button type="button" className={styles.secondaryButton} data-add-for={draft.key} onClick={() => onAdd(draft.key)}>
              Add Subtask <span className="visually-hidden">to {name}</span>
            </button>
          )}
          {canRemove && (
            <button type="button" className={styles.removeButton} onClick={() => onRemove(draft.key)}>
              Remove <span className="visually-hidden">{name}</span>
            </button>
          )}
        </div>
      )}
      {draft.subtasks.length > 0 && (
        <div className={styles.subtasks}>
          {draft.subtasks.map((subtask, index) => (
            <TaskDraftEditor
              {...props}
              key={subtask.key}
              draft={subtask}
              number={`${number}.${index + 1}`}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
}
