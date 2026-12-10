import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ApiError } from "../api/client";
import { useDevelopers, useTasks } from "../api/queries";
import type { Task } from "../api/types";
import { useAnnounce } from "../ui/announce";
import { EmptyState, ErrorState, LoadingState } from "../ui/PageState";
import { TaskRow } from "./TaskRow";
import { inTreeOrder } from "./taskTree";
import styles from "./TaskListPage.module.css";

type Notice = { kind: "created" | "change"; text: string };

export function TaskListPage() {
  const tasks = useTasks();
  const location = useLocation();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const [created] = useState(() => (location.state as { created?: string } | null)?.created);
  const [notice, setNotice] = useState<Notice | undefined>(() =>
    created === undefined ? undefined : { kind: "created", text: `Task created: ${created}` },
  );

  function report(change: string | undefined) {
    setNotice(change === undefined ? undefined : { kind: "change", text: change });
    if (change !== undefined) announce(change);
  }

  useEffect(() => {
    if (created !== undefined) void navigate(location.pathname, { replace: true, state: null });
  }, [created, navigate, location.pathname]);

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
      {notice && (
        <p className={notice.kind === "created" ? styles.success : styles.change} data-kind={notice.kind}>
          {notice.text}
        </p>
      )}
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
        <TaskTable tasks={tasks.data} onReport={report} />
      )}
    </section>
  );
}

function TaskTable({ tasks, onReport }: { tasks: Task[]; onReport: (change: string | undefined) => void }) {
  const developers = useDevelopers();
  return (
    <>
      {developers.isError && (
        <div role="alert" className={styles.notice}>
          <p>Couldn't load developers, so assignees can't be changed right now.</p>
          <button type="button" className={styles.noticeButton} onClick={() => void developers.refetch()}>
            Try again
          </button>
        </div>
      )}
      <div className={styles.card}>
        <table className={styles.table} role="table" aria-labelledby="tasks-heading">
          <thead className={styles.head}>
            <tr role="row">
              <th role="columnheader" scope="col">Task Title</th>
              <th role="columnheader" scope="col">Skills</th>
              <th role="columnheader" scope="col">Status</th>
              <th role="columnheader" scope="col">Assignee</th>
            </tr>
          </thead>
          <tbody>
            {inTreeOrder(tasks).map(({ task, depth, parent }) => (
              <TaskRow key={task.id} task={task} depth={depth} parent={parent} developers={developers.data} onReport={onReport} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
