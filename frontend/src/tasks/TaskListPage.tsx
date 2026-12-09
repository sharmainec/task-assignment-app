import { Link } from "react-router";
import { ApiError } from "../api/client";
import { useTasks } from "../api/queries";
import type { Task } from "../api/types";
import { EmptyState, ErrorState, LoadingState } from "../ui/PageState";
import { SkillChips } from "../ui/SkillChips";
import { StatusBadge } from "../ui/StatusBadge";
import styles from "./TaskListPage.module.css";

export function TaskListPage() {
  const tasks = useTasks();

  return (
    <section className={styles.page}>
      <div className={styles.heading}>
        <h1 id="tasks-heading">Tasks</h1>
        {tasks.data && tasks.data.length > 0 && (
          <p className={styles.count}>
            {tasks.data.length} {tasks.data.length === 1 ? "task" : "tasks"}
          </p>
        )}
      </div>
      {tasks.isPending ? (
        <LoadingState label="Loading tasks" />
      ) : tasks.isError ? (
        <ErrorState
          title="Couldn't load tasks"
          message={tasks.error instanceof ApiError ? tasks.error.message : "Something went wrong."}
          onRetry={() => void tasks.refetch()}
        />
      ) : tasks.data.length === 0 ? (
        <EmptyState title="No tasks yet">
          <Link to="/tasks/new">Create the first task</Link>
        </EmptyState>
      ) : (
        <TaskTable tasks={tasks.data} />
      )}
    </section>
  );
}

function TaskTable({ tasks }: { tasks: Task[] }) {
  return (
    <div className={styles.card}>
      <table className={styles.table} role="table" aria-labelledby="tasks-heading">
        <thead className={styles.head}>
          <tr role="row">
            <th role="columnheader" scope="col">Title</th>
            <th role="columnheader" scope="col">Skills</th>
            <th role="columnheader" scope="col">Status</th>
            <th role="columnheader" scope="col">Assignee</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr key={task.id} role="row" className={styles.row}>
              <td role="cell" className={styles.title}>
                {task.title}
              </td>
              <td role="cell" data-label="Skills">
                <SkillChips skills={task.skills} />
              </td>
              <td role="cell" data-label="Status">
                <StatusBadge status={task.status} />
              </td>
              <td role="cell" data-label="Assignee">
                {task.assignee ? task.assignee.name : <span className={styles.muted}>Unassigned</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
