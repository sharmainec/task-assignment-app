# Task Assignment App

A full-stack task management application with skill-based assignment and eligibility validation. Developers have skills, tasks require skills, and a task can only be assigned to a developer who has every skill it requires.

- **Tasks and subtasks.** A task has a title, a status (To-do, In Progress or Done), required skills and an assignee. Subtasks have the same properties and nest up to 10 levels deep. The Create Task(s) page builds a task and all its subtasks, and one Save stores the whole tree.
- **Skill-based assignment.** The Assignee dropdown offers only developers who have every skill a task requires, and the database refuses any other assignment.
- **Completion rule.** A task can be Done only when all its subtasks are Done.
- **Skill identification.** When a task or subtask is saved without skills, the backend asks an LLM (Google Gemini) to identify them from the title, and the task list marks those skills "Identified automatically".

The stack is a React single-page app served by nginx, an Express API on Node.js, and PostgreSQL. Docker Compose runs all three, so running the app needs only Docker.

## Screenshots

The task list. Each subtask appears under its parent, indented one step per level, with its own status and assignee. The Assignee dropdown offers only developers who have every skill the task requires.

![The task list with three tasks and their subtasks, each row showing a title, skills, a Status dropdown and an Assignee dropdown, with subtasks indented under their parents](docs/screenshots/task-list.png)

The Create Task(s) page, laid out like the design wireframe. Each box has an Add Subtask button, subtasks nest to any depth up to 10 levels, and one Save button sends the whole tree. Skills are optional, and every new task starts unassigned.

![The Create Task(s) page with Task 1 and nested boxes numbered Subtask 1.1, 1.1.1, 1.1.2 and 1.2, each with a title, skill checkboxes, Add Subtask and Remove buttons](docs/screenshots/create-task.png)

On a phone, each task is a card, and subtask cards are indented.

<img src="docs/screenshots/task-list-phone.png" alt="The task list on a 375 pixel wide screen, with each task shown as a card and subtask cards indented under their parents" width="300">

## Contents

- [Screenshots](#screenshots)
- [Run the app with Docker Compose](#run-the-app-with-docker-compose)
- [System design](#system-design)
- [API](#api)
- [More documentation](#more-documentation)
- [Assumptions](#assumptions)
- [Dependencies](#dependencies)

## Run the app with Docker Compose

Running the app needs only Docker with Docker Compose v2: Docker Desktop on macOS or Windows, or Docker Engine with the Compose plugin on Linux. Node.js and PostgreSQL run inside the containers. The images build on both ARM64, such as Apple silicon, and AMD64.

### First run

1. Clone the repository and open its folder.

   ```bash
   git clone https://github.com/sharmainec/task-assignment-app.git
   ```

   ```bash
   cd task-assignment-app
   ```

2. Copy the example settings file. If the folder already has a `.env` file, for example with port settings, skip this step and add the key to that file.

   ```bash
   cp .env.example .env
   ```

3. Put a Google Gemini API key after `LLM_API_KEY=` in `.env`. Create one for free at https://aistudio.google.com/apikey with a Google account, or use the key you were sent for this project. No card is needed. Without a key, the app still runs, but it refuses to save a task without skills and says that no key is set.
4. Build the images and start the containers.

   ```bash
   docker compose up --build
   ```

   On a Mac with a fast connection, a build without Docker's cache took 18 seconds and the first start 17 seconds. The first build also downloads the Node.js, nginx and PostgreSQL base images. The app is ready when the log shows `API listening on http://localhost:3000` and the `web` container has started.
5. Open http://localhost:8080.

The API log says `Skill identification uses gemini-3.5-flash-lite` when it found the key. Compose reads `.env` when it starts and passes the key to the `api` container only. The key is not in any image, and it never reaches the browser. `LLM_MODEL`, `LLM_BASE_URL` and `LLM_TIMEOUT_MS` can be set in the same file. [The settings table](docs/development.md#develop-and-test-without-the-api-container) describes them.

On Gemini's free tier, Google may use the text sent to improve its products, and human reviewers may read it. The API sends only task titles, together with the names and descriptions of the skills. Google shows each key's limits only in AI Studio. On 2026-12-10 it showed 15 requests a minute and 500 a day for `gemini-3.5-flash-lite` on the free tier. A save makes one request for every 25 tasks without skills. A request that fails with a network error, a server error or an answer that does not fit the expected format is sent once more. The API does not limit how often it is called, so one user saving many large trees can use up the day's quota for everyone; after that, saves without skills are refused until the quota resets at midnight Pacific time. A save whose tasks all have skills makes no request.

### Containers

```mermaid
flowchart TB
    browser["Browser"] -->|"http://localhost:8080"| web
    subgraph compose ["Docker Compose"]
        web["web<br/>nginx 1.29<br/>serves the React app<br/>forwards /api/"] -->|"http://api:3000"| api["api<br/>Node.js 22, Express 5<br/>runs migrations, then listens"]
        api -->|"db:5432"| db[("db<br/>PostgreSQL 16<br/>volume db-data")]
    end
    api -->|"HTTPS"| gemini["Google Gemini API"]
```

| Container | Image | Port on your machine | Reachable from |
| --- | --- | --- | --- |
| `web` | built from `frontend/Dockerfile` on `nginx:1.29-alpine` | 8080 | this machine only, unless you open it to the network |
| `api` | built from `backend/Dockerfile` on `node:22-alpine` | 3000 | this machine only |
| `db` | `postgres:16-alpine` | 5432 | this machine only |

The containers start in order. `db` starts first, `api` starts once `db` is healthy, and `web` starts once `api` is healthy. The API container applies any pending migrations before it starts listening, so the first start creates the tables and the seed data, and a later start prints `Database is up to date`. If a migration fails, the API stops and never reports healthy, so `web` does not start.

The browser talks only to `web`. nginx serves the built app, answers any page URL with `index.html` so a reload or a direct link works, and forwards every request under `/api/` to `api` by its service name inside the Compose network. The browser never sees the name `api`, and the API needs no CORS headers. Each container restarts on its own after a crash, unless you stopped it.

### Everyday commands

Run these from the repository root.

| Task | Command |
| --- | --- |
| Start in the background | `docker compose up -d` |
| Start and follow the logs | `docker compose up` |
| Rebuild after changing the code | `docker compose up --build -d` |
| See which containers run and whether they are healthy | `docker compose ps` |
| Follow the API's log | `docker compose logs -f api` |
| Stop the containers and keep them | `docker compose stop` |
| Stop and remove the containers, keeping the data | `docker compose down` |
| Run pending migrations again | `docker compose restart api` |
| Check the API | `curl http://localhost:3000/api/health`, which prints `{"status":"ok"}` |

Migrations need no command of their own. The API container runs them every time it starts. On older Docker installs, `docker-compose` with a hyphen does the same as `docker compose`.

### Data and ports

The data lives in the `db-data` volume, so it survives `docker compose down` and a restart. `docker compose down -v` deletes it. All three containers listen on `127.0.0.1` only, so other machines on the network cannot reach them. The API has no sign-in, and every save without skills uses the Gemini quota, so the app stays private by default. To try the app from another device on your network, set `WEB_BIND_ADDRESS=0.0.0.0` in `.env` and start again. Then anyone on that network can create tasks and use the quota.

If port 8080, 3000 or 5432 is taken, set `WEB_PORT`, `API_PORT` or `POSTGRES_PORT` in `.env`. The database user, password and name default to `taskapp`. To change them, set `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` in `.env` before the first start, because PostgreSQL reads them only when it creates the `db-data` volume. Any characters work, except that Compose reads `$` as the start of a variable, so write a `$` as `$$`.

To start again with an empty database, delete the volume. **This deletes every task permanently.** The next start creates the tables and the seed data again.

```bash
docker compose down -v
```

### Troubleshooting

- **`Bind for ...:5432 failed: port is already allocated`, or the same for 3000 or 8080.** Another program uses that port, often a PostgreSQL installed on your machine. Set `WEB_PORT`, `API_PORT` or `POSTGRES_PORT` in `.env`, for example `POSTGRES_PORT=5433`, and start again.
- **`Cannot connect to the Docker daemon`.** Docker is not running. Start Docker Desktop, or the Docker service on Linux, and wait until it is ready.
- **`dependency failed to start: container ... api ... is unhealthy`.** The API stopped while starting, and it keeps restarting. Run `docker compose logs api` to see why. It prints one message, such as `Invalid environment` with the name of the setting in `.env` that is wrong, or `password authentication failed`. Fix `.env`, then run `docker compose up -d` again.
- **"Skills can't be identified automatically on this server."** `LLM_API_KEY` is not set, or Google rejected it. Check the key in `.env`, then run `docker compose up -d` so the API reads it again. The API log shows `Skill identification uses ...` when it found a key.
- **"The skill service is unavailable", "Identifying skills took too long" or "Too many requests to the skill service".** Gemini answered with a server error twice, took longer than `LLM_TIMEOUT_MS`, or the free quota is used up. Gemini's free model often answers "high demand" for a few seconds at a time. Wait a minute and save again, or choose the skills yourself.
- **The page shows "Can't reach the server".** The API is down or restarting. Run `docker compose ps` and `docker compose logs api`.

## System design

Docker Compose runs three containers. `db` runs PostgreSQL 16, and `api` runs the Express 5 server on Node.js 22. `web` runs nginx, which serves the built React app and forwards every request under `/api/` to `api`. The browser talks to one address, so the API needs no CORS headers.

The frontend loads data through TanStack Query and changes it only through the API. It offers only qualified developers in each assignee dropdown, but the database still decides: a refused change comes back as an error code, and the page shows the reason.

A request passes through three layers:

1. `routes.ts` checks the path and body with Zod and returns `VALIDATION_ERROR` for anything invalid.
2. `queries.ts` runs plain SQL with `pg`. Every write runs in one `READ COMMITTED` transaction. Creating a task goes through `tasks/service.ts` first, which asks the LLM for the skills of any task saved without them, before the transaction opens.
3. PostgreSQL stores the data and enforces every rule that must always hold: keys, constraints, the skill rule, and the subtask rule. Triggers check the skill rule when the transaction commits, and the subtask rule at each statement.

The API does not repeat these rules in TypeScript. When the database refuses a write, the API turns the refusal into a stable error code, such as `SKILL_MISMATCH` or `SUBTASKS_NOT_DONE`.

A subtask is a row in `tasks` with a `parent_id`. The API takes a whole tree in one `POST` and saves it in one transaction. `GET /api/tasks/:id` returns a task with its subtree, and `GET /api/tasks` returns every task flat, which the list page arranges into the tree.

When a task or subtask is created without skills, the backend asks an LLM which of the skills in the database its title needs, and saves the answer as the task's required skills. The person creating the task does nothing extra. [Skills identified automatically](docs/api.md#skills-identified-automatically) describes the call and what happens when it fails.

[The skill rule](docs/database.md#the-skill-rule) and [the subtask rule](docs/database.md#the-subtask-rule) explain the triggers and their locks. [API](#api) lists the endpoints and error codes. [Design decisions](docs/design-decisions.md) gives the reason for each choice.

## API

The API serves JSON under `/api` on port 3000.

| Method and path | Returns |
| --- | --- |
| `POST /api/tasks` | Creates a task and returns it |
| `GET /api/tasks` | Every task, in the order they were created |
| `GET /api/tasks/:id` | One task with all its properties |
| `PATCH /api/tasks/:id` | Assigns or unassigns the task, changes its status, or both, and returns the task |
| `GET /api/skills` | Every skill |
| `GET /api/skills/:id` | One skill and the developers who have it |
| `GET /api/developers` | Every developer and their skills |
| `GET /api/developers/:id` | One developer, their skills, and the tasks assigned to them |
| `GET /api/health` | Whether the API can reach the database |

Every error response has the shape `{ "error": { "code": "...", "message": "..." } }`, and some add a `details` object. Clients should branch on `code`, which is stable. A broken business rule returns 422 with `SKILL_MISMATCH`, `SUBTASKS_NOT_DONE` or `PARENT_TASK_DONE`. When a task is saved without skills and the LLM cannot identify them, the API returns 503 `SKILL_IDENTIFICATION_UNAVAILABLE` and saves nothing.

[The API reference](docs/api.md) has the request and response shapes, the limits, and every error code.

## More documentation

| Document | What it covers |
| --- | --- |
| [Development and tests](docs/development.md) | Running the API and the frontend on your machine, the settings, the project layout, and what each test file covers |
| [Database](docs/database.md) | The tables, the skill rule and the subtask rule with their triggers and locks, and how migrations run |
| [API reference](docs/api.md) | Every endpoint with example requests and responses, skill identification, and every error code |
| [Design decisions](docs/design-decisions.md) | Why each main technical choice was made, and the alternatives considered |

## Assumptions

The requirements leave these points open. Each one is a choice this app makes, and the linked section gives the reason.

- **A save creates one task and its subtasks.** The wireframe shows one top-level box, "New Task Component 1", and only Add Subtask buttons, so the Create Task(s) page builds one task with any number of subtasks. "Task(s)" refers to that task and its subtasks. Several separate top-level tasks need several saves.
- **Subtasks are nested at most 10 levels deep, and one save creates at most 100 tasks.** The requirements set no limit. The limits keep one request small, and the form stops offering Add Subtask at either one. See [Tasks](docs/api.md#tasks).
- **Done applies to direct subtasks, and so to every level below.** A task can be Done only when its direct subtasks are Done. Each of those can be Done only when its own subtasks are Done, so a Done task has no unfinished task anywhere below it. See [The subtask rule](docs/database.md#the-subtask-rule).
- **A subtask of a Done task cannot be reopened.** The requirements do not say what happens when a subtask is reopened after its parent is Done. The app refuses with `PARENT_TASK_DONE`, so Done keeps its meaning, and the user reopens the parent first. See [Design decisions](docs/design-decisions.md).
- **Nothing changes a task the user did not change.** Completing the last subtask does not complete its parent, and nothing reopens a parent automatically.
- **A new subtask starts as an unassigned To-do task, like any new task.** It is assigned and its status is changed from the task list, by its own required skills.
- **A save is not protected against being sent twice.** If the connection drops after the API has saved a tree but before the browser receives the answer, the page shows an error, and saving again creates a second copy. Preventing that needs an idempotency key: the browser sends a unique id with each save, and the API saves each id once. The requirements do not ask for it, so the app does not have one. A slow LLM is unlikely to cause it: skill identification for one save stops after `LLM_TIMEOUT_MS`, well under nginx's 60-second wait. That limit covers only skill identification. The database work that follows has no limit of its own, so an unusually slow database could still keep a save running after nginx gives up. See [Design decisions](docs/design-decisions.md).
- **Subtasks are added only when their tree is created.** The requirements ask for subtasks on the creation page only, so no endpoint adds a subtask to an existing task, moves a subtask to another parent, or deletes a task. Deleting a task in the database deletes its subtasks.

## Dependencies

### Backend

| Package | Why |
| --- | --- |
| `express` | HTTP server and routing for the API. |
| `zod` | Checks data that comes from outside the program, such as environment variables and request bodies, and gives each check a TypeScript type. |
| `pg` | PostgreSQL client for Node.js. It runs plain SQL and supports transactions and advisory locks. |
| `typescript` | Static types for the backend. Pinned to 6.0 because `typescript-eslint` supports TypeScript versions below 6.1 only. |
| `eslint` | Runs the lint rules in `eslint.config.js` with `npm run lint`. |
| `typescript-eslint` | Lint rules that use the TypeScript types. They catch what the compiler allows, such as a promise that is never awaited, or a value of type `any`, like `req.body`, used without being parsed first. |
| `tsx` | Runs TypeScript files directly, such as the migration command, without a build step. |
| `vitest` | Test runner with native TypeScript and ES module support. |
| `vite` | `vitest.config.ts` imports `loadEnv` from it to read `backend/.env`. Vitest also needs it as a peer dependency, and listing it pins the version that the config imports. |
| `supertest` | Sends HTTP requests to the Express app in tests without starting a server on a port. |
| `@types/node`, `@types/pg`, `@types/express`, `@types/supertest` | Type definitions for those packages. |

### Frontend

| Package | Why |
| --- | --- |
| `react`, `react-dom` | The requirements ask for React. |
| `@tanstack/react-query` | Loads data from the API and keeps it in one cache that both pages share. It tracks loading and error states, retries a failed load once, and refreshes the data when the window regains focus. |
| `react-router` | Gives each page its own URL, so the Back button, links, and a reload work as expected. |
| `nginx` (Docker image) | Serves the built app in Docker Compose and forwards `/api/` to the API. It is small and only serves files, so the production image runs no Node.js. |
| `vite`, `@vitejs/plugin-react` | Development server and production build. The dev server forwards `/api` to the backend, so the browser talks to one address and the API needs no CORS headers. |
| `typescript`, `@types/react`, `@types/react-dom`, `@types/node` | Static types, with the same strict settings as the backend. Pinned to 6.0 for `typescript-eslint`. |
| `eslint`, `typescript-eslint`, `eslint-plugin-react-hooks` | The backend's type-aware lint rules, plus the rules of hooks, which catch a hook called conditionally or reading stale values. |
| `vitest`, `jsdom` | Runs the unit and component tests in a simulated browser. |
| `@testing-library/react`, `@testing-library/dom`, `@testing-library/user-event`, `@testing-library/jest-dom` | Find elements by their role and label, act as a user does with clicks and key presses, and assert on what the user sees. |
| `msw` | Answers the app's requests in component tests at the `fetch` level. The tests describe the API's replies without knowing how the client code is written. |
| `@playwright/test` | Runs the end-to-end tests in a real browser, and starts the API and the frontend for them. |
| `@axe-core/playwright` | Checks each page for accessibility problems, such as low colour contrast or controls without a label. |
| `pg`, `@types/pg` | The end-to-end tests create and drop their own database, and reset it between tests. |
