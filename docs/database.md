# Database

The schema, the two business rules the database enforces, and how migrations run.

[Back to the README](../README.md)

## Database design

```mermaid
erDiagram
	developers ||--o{ developer_skills : has
	skills ||--o{ developer_skills : "held by"
	tasks ||--o{ task_skills : requires
	skills ||--o{ task_skills : "required by"
	developers |o--o{ tasks : "assigned to"
	tasks |o--o{ tasks : "parent of"

	developers {
		serial id PK
		varchar name UK
	}
	skills {
		serial id PK
		varchar name UK
		varchar description
	}
	tasks {
		serial id PK
		varchar title
		task_status status
		integer assignee_id FK
		integer parent_id FK
		skill_source skill_source
		timestamptz created_at
		timestamptz updated_at
	}
	developer_skills {
		integer developer_id PK, FK
		integer skill_id PK, FK
	}
	task_skills {
		integer task_id PK, FK
		integer skill_id PK, FK
	}
```

The tables map to the requirements as follows:

- A developer has a name and any number of skills, through `developer_skills`.
- A skill is shared. Many developers can hold the same skill, and many tasks can require it.
- A task has a title, a status, and any number of required skills, through `task_skills`.
- A task has at most one assignee, `tasks.assignee_id`. A developer can be assigned many tasks.
- `status` is the `task_status` enum, with the values `To-do`, `In Progress`, and `Done`. New tasks start as `To-do`.
- A subtask is a row in `tasks` whose `parent_id` points to its parent task, so it has every property a task has: a title, a status, required skills, and an assignee. A task with no parent has `parent_id` NULL and is called a root task. Subtasks can have subtasks of their own, to any depth.
- `skill_source` records where a task's required skills came from: `user` when the person creating the task chose them, `llm` when the backend identified them from the title. It defaults to `user`, so tasks created before migration `006` keep `user`.
- A skill can have a `description`, at most 300 characters. Migration `006` describes Frontend and Backend. Skill identification sends the descriptions to the LLM so it knows what each skill means. A skill without a description is sent by name only.

### Constraints

- Developer names and skill names are unique.
- Developer names are at most 100 characters, skill names at most 50, and task titles at most 500.
- Names, titles and skill descriptions must contain at least one character that is not whitespace. The database rejects an empty string, spaces only, or tabs only. A skill's description may be NULL.
- Each join table has a composite primary key, so a developer cannot hold the same skill twice, and a task cannot require the same skill twice.
- A subtask's id must be greater than its parent's id: `CHECK (parent_id < id)`. A task therefore cannot be its own parent, and the parent links cannot form a loop, because following them always reaches smaller ids and ends at a root task. Ids come from a sequence, so a parent is always numbered before the subtasks inserted after it.
- Indexes on `developer_skills(skill_id)`, `task_skills(skill_id)`, `tasks(assignee_id)`, and `tasks(parent_id)` serve the reverse lookups. The composite primary keys serve lookups by developer and by task.

### What happens on delete

| Deleted row | Effect |
| --- | --- |
| Developer | Their skill links are deleted. Their tasks stay and become unassigned. |
| Task | Its required-skill links are deleted, and so are its subtasks, at every depth. |
| Skill | Developer links to the skill are deleted. The delete fails if any task requires the skill. |

### Seed data

Migration `002_seed_developers_and_skills.sql` inserts the developers and skills that the requirements list.

| Developer | Skills |
| --- | --- |
| Alice | Frontend |
| Bob | Backend |
| Carol | Frontend, Backend |
| Dave | Backend |

The seed links rows by name, never by id, and uses `ON CONFLICT DO NOTHING`. Running it again adds no duplicates and keeps rows that already exist.

## The skill rule

The requirements say a task can only be assigned to a developer who has the skills it requires. The database enforces this rule in migration `003_enforce_assignee_skills.sql`, with the row locks changed in `004_lock_rows_without_blocking_foreign_keys.sql`. The assignee must have every skill that the task requires. A task that requires Frontend and Backend can go to Carol only. A task that requires no skills can go to anyone.

### Why the database enforces it

The rule spans three tables, so a `CHECK` constraint cannot express it. Checking it only in the API would let any other writer break it, such as a script, a migration, or a later feature. The triggers enforce the rule for every writer, and the API turns their refusal into a clear error message (see [Design decisions](design-decisions.md)).

### When the rule is checked

Constraint triggers check the rule after every change that could break it:

- A task is created with an assignee, or its assignee changes.
- A required skill is added to or changed on a task that already has an assignee.
- A developer loses or changes a skill that one of their assigned tasks requires.

Removing a required skill from a task, or giving a developer a new skill, can only make the rule easier to meet, so those changes are not checked.

The triggers are `DEFERRABLE INITIALLY DEFERRED`. PostgreSQL runs the check when the transaction commits, not after each statement. A transaction can pass through an invalid state, for example assigning a task first and adding the developer's skill second, as long as the data is valid when it commits. If the data is still invalid at commit, the whole transaction rolls back.

To run the check before commit, run `SET CONSTRAINTS task_assignee_has_required_skills IMMEDIATE` inside the transaction.

### What a violation looks like

The commit fails with this error:

- SQLSTATE `23514` (`check_violation`)
- constraint `task_assignee_has_required_skills`
- table `tasks`
- the message `Developer 1 cannot be assigned task 7: missing required skill(s) Backend`
- the detail `missing_skills=Backend`, which code can parse without reading the message

The detail lists the missing skills sorted by name and separated by commas, for example `missing_skills=Backend,Frontend`. The same error appears when the change that breaks the rule is the removal of a developer's skill.

### Why the checks take locks

Two transactions that are each valid alone can break the rule together. Suppose one transaction removes Alice's Frontend skill while another assigns her a Frontend task. Neither transaction sees the other's uncommitted change, so without locks both checks pass and both commit.

Each check locks rows with `SELECT ... FOR NO KEY UPDATE` before it reads:

- A check that starts from a task locks the task row, then the assignee's developer row.
- A check that starts from a developer's skills locks the developer row.

Two checks for the same developer therefore run one after the other. The second check waits for the first transaction to finish, then sees its changes. The task lock matters as well. Without it, a transaction that adds a required skill to a task can commit while another transaction assigns that task to a developer without the skill. The tests in `backend/tests/assignee-skills.test.ts` reproduce both races with two database connections, and they fail when the locks are removed.

The lock is `FOR NO KEY UPDATE`. It conflicts with itself, so checks for one developer still run in turn. It does not conflict with the `FOR KEY SHARE` lock that PostgreSQL's foreign-key check takes when a task is assigned or gains a skill. Migration `003` used `FOR UPDATE`, which conflicts with `FOR KEY SHARE`, so two transactions that assigned tasks to the same developer at once could deadlock with error `40P01`. Migration `004` changes the lock to `FOR NO KEY UPDATE`. Two tests fail with `40P01` on `003` alone.

### Why the rule requires READ COMMITTED

The locks work only under PostgreSQL's default isolation level, `READ COMMITTED`. At that level, each statement reads the latest committed data, so a check that waited for a lock sees the other transaction's change. Under `REPEATABLE READ` and `SERIALIZABLE`, a check reads the snapshot taken when its transaction started, and it can miss a concurrent change.

Each check therefore starts by checking the isolation level. In a transaction that is not `READ COMMITTED`, a change that needs the check fails with this error:

- SQLSTATE `0A000` (`feature_not_supported`)
- constraint `task_assignee_has_required_skills`
- table `tasks`
- the message `The assignee skill rule requires READ COMMITTED, but this transaction is REPEATABLE READ`

At those isolation levels, a transaction cannot assign a task, add or change a task's required skill, or remove or change a developer's skill. That includes deleting a developer who has skills, or a skill that a developer has, because the delete removes rows from `developer_skills`. Reads, unassigning a task, removing a task's required skill, and giving a developer a new skill still work. The [subtask rule](#the-subtask-rule) adds its own limits on status changes. The app uses `READ COMMITTED` for every transaction.

## The subtask rule

The requirements say a task can only be Done when all its subtasks are Done. Migration `005_add_subtasks.sql` enforces the rule with two triggers on `tasks`:

| Trigger | Refuses | Error constraint | Error detail |
| --- | --- | --- | --- |
| `task_done_requires_subtasks_done` | changing a task to Done while one of its direct subtasks is not Done | `task_done_requires_subtasks_done` | `subtask_ids=4,5`, the unfinished subtasks |
| `subtask_reopen_requires_parent_not_done_on_insert` and `_on_update` | adding an unfinished subtask to a Done task, moving an unfinished task under a Done task, or changing a subtask of a Done task away from Done | `subtask_reopen_requires_parent_not_done` | `parent_id=3` |

Both errors use SQLSTATE `23514` (`check_violation`) and table `tasks`.

The first trigger checks direct subtasks only, but the rule holds at every depth. Every Done task's direct subtasks are Done, and each of those has Done subtasks too, so a Done task has no unfinished task anywhere below it.

The second trigger keeps that true afterwards. Without it, reopening a subtask would leave its parent Done with an unfinished subtask. The triggers never change a task the user did not change: completing the last subtask does not complete the parent, and the database refuses to reopen a subtask instead of reopening its parent. To reopen a subtask of a Done task, reopen the parent first.

The triggers are ordinary `AFTER` row triggers, not deferred ones, so a refused change fails at its own statement. They run after the whole statement, so one `UPDATE` can complete a parent and its subtasks together.

### Why the subtask checks take locks

Two transactions can break the rule together. One completes a parent while the other reopens one of its subtasks, or adds a new one. Each would see the other's change only after it commits.

- The `UPDATE` that completes a parent locks the parent row, then the trigger reads the subtasks.
- The subtask trigger locks the parent row with `SELECT ... FOR SHARE` before it reads the parent's status.

These two locks conflict, so the second transaction waits until the first one finishes. At `READ COMMITTED` it then reads the committed change and refuses its own. The trigger that completes a parent locks no subtask rows, so the two checks cannot deadlock. Two subtasks of one parent take `FOR SHARE` locks, which do not conflict with each other, so they can change at the same time. `backend/tests/subtasks.test.ts` reproduces each race in both orders with two connections, and the race tests fail when the `FOR SHARE` lock is removed.

Like the skill rule, both triggers require `READ COMMITTED` and fail with SQLSTATE `0A000` otherwise. At other isolation levels, a transaction cannot complete a task, add a subtask, move a task under a parent, or reopen a subtask. It can still create root tasks and change any status except to Done.

## Migrations

`npm run migrate` applies every migration in `backend/migrations` that the database has not recorded yet, in file name order. The runner works as follows:

- It records each applied migration and a SHA-256 checksum of the file in the `schema_migrations` table.
- It runs each migration in its own transaction. A failed migration rolls back completely, and the migrations before it stay applied.
- It holds a PostgreSQL advisory lock while it runs, so two runners cannot apply the same migration at once.
- It refuses to run when an applied migration was edited or deleted, when two files share a number, when a new file is numbered before one that is already applied, or when a file name does not look like `001_lowercase_words.sql`.

To change the schema, add a new file named like `007_describe_the_change.sql`. Never edit a migration that is already on `main`.
