# API reference

Every endpoint, its request and response shapes, and every error code.

[Back to the README](../README.md)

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

Skills and developers are sorted by name. An `:id` must be a whole number from 1 to 2147483647, the range of the database's `SERIAL` ids. Any other value, such as `0`, `abc`, `1.5`, `01` or a broken percent-encoding like `%E0`, returns `VALIDATION_ERROR`.

## Tasks

A task has this shape:

```json
{
  "id": 7,
  "title": "As a logged-in user, I want to update my profile",
  "status": "To-do",
  "skills": [{ "id": 2, "name": "Backend" }, { "id": 1, "name": "Frontend" }],
  "assignee": null,
  "parentId": null,
  "skillSource": "user",
  "createdAt": "2026-12-10T02:00:00.000Z",
  "updatedAt": "2026-12-10T02:00:00.000Z"
}
```

`status` is `To-do`, `In Progress` or `Done`. `assignee` is `null` or `{ "id", "name" }`. `parentId` is the parent task's id for a subtask, and `null` for a root task. `skillSource` is `user` when the person creating the task chose its skills, and `llm` when the backend identified them. `skills` is sorted by name. Times are UTC in ISO 8601.

```http
POST /api/tasks
Content-Type: application/json

{ "title": "As a logged-in user, I want to update my profile", "skillIds": [1, 2] }

201 Created
Location: /api/tasks/7
(the task, as above, with "subtasks": [])
```

The body accepts three fields:

- `title` (required): whitespace at either end is removed. The rest must be 1 to 500 characters, must contain something other than whitespace, and must not contain a NUL character.
- `skillIds` (optional): the ids of the skills the task requires. A repeated id is stored once. Leaving it out is the same as `[]`, and both mean "identify the skills for me": the backend asks the LLM. A task can't be saved as explicitly needing no skills, but the LLM may find that none apply.
- `subtasks` (optional): a list of subtasks, each with the same three fields. Leaving it out is the same as `[]`.

Any other field, including `assigneeId` and `status`, is rejected: every new task and subtask starts as an unassigned To-do task. A request saves the whole tree in one transaction. If any part is invalid, nothing is created.

A request creates at most 100 tasks, counting subtasks, and nests subtasks at most 10 levels deep, counting the root task as level 1. A request past either limit returns `VALIDATION_ERROR`. These limits are assumptions, because the requirements set none. They keep one request small and quick to save. The API accepts a body of up to 512 KB, so the largest tree fits even when every title is 500 characters written as JSON escapes such as `\u5b57`, 6 bytes each.

```http
POST /api/tasks
Content-Type: application/json

{
  "title": "Launch the profile page",
  "skillIds": [1],
  "subtasks": [
    { "title": "Design the form" },
    { "title": "Build the API", "skillIds": [2], "subtasks": [{ "title": "Write the query", "skillIds": [2] }] }
  ]
}

201 Created
Location: /api/tasks/7
```

```json
{
  "id": 7,
  "title": "Launch the profile page",
  "status": "To-do",
  "skills": [{ "id": 1, "name": "Frontend" }],
  "assignee": null,
  "parentId": null,
  "createdAt": "2026-12-10T02:00:00.000Z",
  "updatedAt": "2026-12-10T02:00:00.000Z",
  "subtasks": [
    {
      "id": 8,
      "title": "Design the form",
      "parentId": 7,
      "skills": [{ "id": 1, "name": "Frontend" }],
      "skillSource": "llm",
      "subtasks": [],
      "...": "the other task fields"
    },
    {
      "id": 9,
      "title": "Build the API",
      "parentId": 7,
      "skills": [{ "id": 2, "name": "Backend" }],
      "subtasks": [{ "id": 10, "title": "Write the query", "parentId": 9, "subtasks": [], "...": "the other task fields" }],
      "...": "the other task fields"
    }
  ]
}
```

"Design the form" was sent without skills, so its skills came from the LLM. An invalid field in a subtask is reported with its path, for example `subtasks.1.subtasks.0.title`. If a skill id does not exist anywhere in the tree, nothing is created, the LLM is not asked, and the response lists every missing id once:

```json
{ "error": { "code": "UNKNOWN_SKILL", "message": "Skill 99 does not exist", "details": { "skillIds": [99] } } }
```

`GET /api/tasks/:id` returns one task with its subtasks, at every depth, in the same shape as the `POST` response. For a subtask, it returns that subtask and the subtasks below it. Subtasks are listed in the order they were created.

`GET /api/tasks` returns every task, root tasks and subtasks alike, as one flat list in creation order, without `subtasks`. A client builds the hierarchy from `parentId`.

Subtasks can only be added when their tree is created. No endpoint adds a subtask to an existing task, moves a subtask, or deletes a task, because the requirements do not ask for them.

### Skills identified automatically

The backend finds every task in the request that has no skills, at any depth, and sends their titles to the LLM, in one call for every 25 titles. The answer can only name skills that exist in the database. Each task gets its own answer, and `skillSource` becomes `llm`. Tasks sent with skills keep them and are never sent to the LLM. Only titles are sent.

The call happens before the database transaction opens, so no database connection waits on the LLM. If the call fails, nothing in the request is saved, and the response says why:

```json
{
  "error": {
    "code": "SKILL_IDENTIFICATION_UNAVAILABLE",
    "message": "Too many requests to the skill service. Wait a minute and try again, or choose skills yourself.",
    "details": { "reason": "rate_limited" }
  }
}
```

| `details.reason` | When |
| --- | --- |
| `not_configured` | `LLM_API_KEY` is not set, or the provider rejects the key, model or URL (any 4xx reply other than 429) |
| `rate_limited` | The provider answered 429: the per-minute or daily free quota is used up |
| `timeout` | Skill identification for the save took longer than `LLM_TIMEOUT_MS` |
| `unavailable` | A network failure or a 5xx reply, twice |
| `invalid_output` | An answer that is not one list of known skills per title, twice |

An answer of no skills is a valid result, not a failure. A title such as "Plan the launch party" needs neither Frontend nor Backend, so that task is saved with no skills and `skillSource` `llm`. The list shows "No skills" and "Identified automatically", and any developer can be assigned to it, because it requires no skill.

A failure is different. When the LLM cannot answer, the save is refused rather than stored without skills, because the empty list would then be a guess that lets anyone be assigned. Choosing skills always works, since it never needs the LLM.

### Assigning a task and changing its status

```http
PATCH /api/tasks/7
Content-Type: application/json

{ "assigneeId": 3, "status": "In Progress" }

200 OK
(the task, with its new assignee and status, and updatedAt set to now)
```

The body accepts `assigneeId`, `status`, or both, and at least one is required:

- `assigneeId`: a developer id, or `null` to unassign. Leaving it out keeps the current assignee.
- `status`: `To-do`, `In Progress` or `Done`, spelled exactly.

Both changes are saved together or not at all. The developer must have every skill the task requires. The database checks this rule when the transaction commits (see [The skill rule](database.md#the-skill-rule)), and the API turns a refusal into:

```json
{
  "error": {
    "code": "SKILL_MISMATCH",
    "message": "The developer is missing required skills: Frontend",
    "details": { "missingSkills": ["Frontend"] }
  }
}
```

A developer id that does not exist returns `UNKNOWN_DEVELOPER`. A subtask is assigned by its own required skills, not its parent's.

`PATCH` returns the task without `subtasks`. The [subtask rule](database.md#the-subtask-rule) adds two refusals. Changing a task to Done while a subtask is not Done returns:

```json
{
  "error": {
    "code": "SUBTASKS_NOT_DONE",
    "message": "Every subtask must be Done first. Not Done: 8, 10",
    "details": { "subtaskIds": [8, 10] }
  }
}
```

`details.subtaskIds` lists the direct subtasks that are not Done. Changing a Done subtask of a Done task to To-do or In Progress returns `PARENT_TASK_DONE`, with the parent's id in `details.parentId`. Reopen the parent first, then the subtask. The API never completes or reopens a task that the request did not name.

## Skills

```http
GET /api/skills

200 OK
[{ "id": 2, "name": "Backend" }, { "id": 1, "name": "Frontend" }]
```

```http
GET /api/skills/1

200 OK
{ "id": 1, "name": "Frontend", "developers": [{ "id": 1, "name": "Alice" }, { "id": 3, "name": "Carol" }] }
```

## Developers

```http
GET /api/developers

200 OK
[
  { "id": 1, "name": "Alice", "skills": [{ "id": 1, "name": "Frontend" }] },
  { "id": 2, "name": "Bob", "skills": [{ "id": 2, "name": "Backend" }] },
  { "id": 3, "name": "Carol", "skills": [{ "id": 2, "name": "Backend" }, { "id": 1, "name": "Frontend" }] },
  { "id": 4, "name": "Dave", "skills": [{ "id": 2, "name": "Backend" }] }
]
```

```http
GET /api/developers/3

200 OK
{
  "id": 3,
  "name": "Carol",
  "skills": [{ "id": 2, "name": "Backend" }, { "id": 1, "name": "Frontend" }],
  "tasks": [{ "id": 7, "title": "As a logged-in user, I want to update my profile", "status": "In Progress" }]
}
```

The ids in these examples depend on insert order. Clients should read ids from the API, never assume them.

## Errors

Every error response has the same shape:

```json
{ "error": { "code": "NOT_FOUND", "message": "Skill 99 does not exist" } }
```

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request is not valid",
    "details": { "issues": [{ "path": "id", "message": "Must be a positive whole number" }] }
  }
}
```

Clients should branch on `code`, which is stable. `message` is for people and can change. Some errors add a `details` object.

| Code | HTTP status | When |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | The request body is not valid JSON, the URL path is not valid percent-encoding, or a value in the request is not valid. For an invalid value, `details.issues` lists each problem with its `path` and `message` |
| `NOT_FOUND` | 404 | No route matches the method and path, or the task, skill or developer in the path does not exist |
| `PAYLOAD_TOO_LARGE` | 413 | The request body is larger than 512 KB |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | The body is not UTF-8, or uses a `Content-Encoding` the server cannot decode |
| `UNKNOWN_SKILL` | 422 | A skill id in the body does not exist. `details.skillIds` lists the missing ids |
| `UNKNOWN_DEVELOPER` | 422 | The `assigneeId` in the body does not exist |
| `SKILL_MISMATCH` | 422 | The developer lacks a skill the task requires. `details.missingSkills` lists the missing skills by name |
| `SUBTASKS_NOT_DONE` | 422 | The task cannot be Done while some of its subtasks are not Done. `details.subtaskIds` lists them |
| `PARENT_TASK_DONE` | 422 | The subtask cannot be reopened while its parent task is Done. `details.parentId` names the parent |
| `SKILL_IDENTIFICATION_UNAVAILABLE` | 503 | A task was sent without skills and the LLM could not identify them. Nothing was saved. `details.reason` says why |
| `INTERNAL_ERROR` | 500 | Anything unexpected. The server logs the cause; the response never includes it |

## Health check

`GET /api/health` runs `SELECT 1` on the database. It returns 200 `{"status":"ok"}`, or 503 `{"status":"unavailable"}` when the database does not answer. Docker Compose uses it to mark the API container healthy. Every request waits at most 5 seconds for a free database connection. If none is free by then, the health check answers 503 and any other request answers `INTERNAL_ERROR`.
