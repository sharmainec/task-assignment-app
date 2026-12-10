import type { Skill } from "../api/types";
import styles from "./SkillChips.module.css";

type Props = { skills: Skill[]; identified?: boolean };

export function SkillChips({ skills, identified = false }: Props) {
  return (
    <div>
      {skills.length === 0 ? (
        <span className={styles.none}>No skills</span>
      ) : (
        <ul className={styles.list}>
          {skills.map((skill) => (
            <li key={skill.id} className={styles.chip}>
              {skill.name}
            </li>
          ))}
        </ul>
      )}
      {identified && <span className={styles.source}>Identified automatically</span>}
    </div>
  );
}
