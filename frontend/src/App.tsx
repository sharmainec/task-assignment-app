import { Route, Routes } from "react-router";
import { NotFoundPage } from "./NotFoundPage";
import { CreateTaskPage } from "./tasks/CreateTaskPage";
import { TaskListPage } from "./tasks/TaskListPage";
import { AppLayout } from "./ui/AppLayout";

export function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<TaskListPage />} />
        <Route path="tasks/new" element={<CreateTaskPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
