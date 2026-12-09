import { useEffect, useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import type { Announce } from "./announce";
import styles from "./AppLayout.module.css";

const ANNOUNCEMENT_MS = 7000;

export function AppLayout() {
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (announcement === "") return;
    const timer = setTimeout(() => setAnnouncement(""), ANNOUNCEMENT_MS);
    return () => clearTimeout(timer);
  }, [announcement]);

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
        <Outlet context={setAnnouncement satisfies Announce} />
      </main>
      <p role="status" className="visually-hidden">
        {announcement}
      </p>
    </>
  );
}
