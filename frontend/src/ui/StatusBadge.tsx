import type { TaskStatus } from "../api/types";
import styles from "./StatusBadge.module.css";

const DOT_CLASS: Record<TaskStatus, string | undefined> = {
  "To-do": styles.todo,
  "In Progress": styles.inProgress,
  Done: styles.done,
};

export function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <span className={styles.badge}>
      <span className={`${styles.dot} ${DOT_CLASS[status]}`} aria-hidden="true" />
      {status}
    </span>
  );
}
