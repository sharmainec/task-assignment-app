import { useId } from "react";
import type { Skill } from "../api/types";
import { TITLE_MAX_LENGTH, type DraftErrors, type DraftField, type TaskDraft } from "./taskDraft";
import styles from "./CreateTaskPage.module.css";

type Props = {
  value: TaskDraft;
  onChange: (draft: TaskDraft, field: DraftField) => void;
  errors: DraftErrors;
  skills: Skill[] | undefined;
  skillsFailed: boolean;
  onRetrySkills: () => void;
};

export function TaskFields({ value, onChange, errors, skills, skillsFailed, onRetrySkills }: Props) {
  const id = useId();
  const titleId = `${id}-title`;
  const titleHintId = `${id}-title-hint`;
  const titleErrorId = `${id}-title-error`;
  const skillsHintId = `${id}-skills-hint`;
  const skillsErrorId = `${id}-skills-error`;

  function toggleSkill(skillId: number, checked: boolean) {
    const skillIds = checked ? [...value.skillIds, skillId] : value.skillIds.filter((each) => each !== skillId);
    onChange({ ...value, skillIds }, "skills");
  }

  return (
    <div className={styles.fields}>
      <div className={styles.field}>
        <label htmlFor={titleId} className={styles.label}>
          Title
        </label>
        <input
          id={titleId}
          className={styles.input}
          type="text"
          autoComplete="off"
          value={value.title}
          onChange={(event) => onChange({ ...value, title: event.target.value }, "title")}
          aria-invalid={errors.title !== undefined}
          aria-describedby={errors.title ? `${titleErrorId} ${titleHintId}` : titleHintId}
        />
        <p id={titleHintId} className={styles.hint}>
          Up to {TITLE_MAX_LENGTH} characters. {value.title.length} / {TITLE_MAX_LENGTH}
        </p>
        {errors.title && (
          <p id={titleErrorId} className={styles.error}>
            {errors.title}
          </p>
        )}
      </div>

      <fieldset className={styles.field} aria-describedby={errors.skills ? `${skillsErrorId} ${skillsHintId}` : skillsHintId}>
        <legend className={styles.label}>Required skills (optional)</legend>
        <p id={skillsHintId} className={styles.hint}>
          Only developers with every chosen skill can be assigned. Leave this empty and skills are identified from the title when you
          save.
        </p>
        {skills ? (
          <div className={styles.skills}>
            {skills.map((skill, index) => (
              <label key={skill.id} className={styles.skill}>
                <input
                  type="checkbox"
                  checked={value.skillIds.includes(skill.id)}
                  onChange={(event) => toggleSkill(skill.id, event.target.checked)}
                  aria-invalid={index === 0 && errors.skills !== undefined ? true : undefined}
                />
                {skill.name}
              </label>
            ))}
          </div>
        ) : skillsFailed ? (
          <div className={styles.skillsProblem}>
            <p>Couldn't load skills. You can still save the task without skills.</p>
            <button type="button" className={styles.secondaryButton} onClick={onRetrySkills}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status" className={styles.hint}>
            Loading skills…
          </p>
        )}
        {errors.skills && (
          <p id={skillsErrorId} className={styles.error}>
            {errors.skills}
          </p>
        )}
      </fieldset>
    </div>
  );
}
