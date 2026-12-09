import type { Skill } from "../api/types";
import styles from "./SkillChips.module.css";

export function SkillChips({ skills }: { skills: Skill[] }) {
  if (skills.length === 0) return <span className={styles.none}>No skills</span>;
  return (
    <ul className={styles.list}>
      {skills.map((skill) => (
        <li key={skill.id} className={styles.chip}>
          {skill.name}
        </li>
      ))}
    </ul>
  );
}
