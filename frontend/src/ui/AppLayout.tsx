import { Link, NavLink, Outlet } from "react-router";
import styles from "./AppLayout.module.css";

export function AppLayout() {
  return (
    <>
      <a className={styles.skipLink} href="#main">
        Skip to main content
      </a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} to="/">
            Task Assignment
          </Link>
          <nav className={styles.nav} aria-label="Main">
            <NavLink className={() => styles.navLink} to="/">
              Tasks
            </NavLink>
            <Link className={styles.primaryLink} to="/tasks/new">
              New task
            </Link>
          </nav>
        </div>
      </header>
      <main id="main" className={styles.main} tabIndex={-1}>
        <Outlet />
      </main>
    </>
  );
}
