"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import styles from "./reset.module.css";

const tips = [
  "Save an idea as a draft while it's fresh. You can write the caption later.",
  "Before you schedule a post, check the account name as well as the platform.",
  "Give your next post one job: teach something, share news, or start a conversation.",
  "Put the most useful detail in the first line of your caption.",
  "Open your calendar before picking a date. Look for a quiet day in the week.",
  "Keep related images together in your media library so they're easier to find for your next post.",
  "Read your caption alongside the image. Use the text to add something the picture doesn't say.",
  "When sharing one idea across channels, adjust the opening line for each audience.",
  "Check Posts & History before scheduling an update on a topic you've covered recently.",
  "Leave room in your schedule for timely news. Not every slot needs a post.",
] as const;

function useResetTheme() {
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      let preference: string | null = null;
      try { preference = localStorage.getItem("postinet.workspace-theme"); } catch { /* Use system preference. */ }
      setTheme(preference === "light" || preference === "dark" ? preference : media.matches ? "dark" : "light");
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return theme;
}

function Tips({ logo }: { logo: string }) {
  const [index, setIndex] = useState(0);
  const [rotates, setRotates] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const media = matchMedia("(min-width: 901px) and (prefers-reduced-motion: no-preference)");
    const sync = () => setRotates(media.matches && !document.hidden);
    sync();
    media.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      media.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  useEffect(() => {
    if (!rotates || focused) return;
    const timer = window.setInterval(() => setIndex(i => (i + 1) % tips.length), 10000);
    return () => window.clearInterval(timer);
  }, [rotates, focused]);
  return (
    <aside className={styles.panel} aria-label="Postinet tips" aria-roledescription="carousel" tabIndex={0}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <div className={styles.content} aria-live="off">
        <p className={styles.tipLabel}>Postinet tips</p>
        <p className={styles.tipText}>{tips[index]}</p>
        <img className={styles.tipLogo} src={logo} alt="Postinet" width="132" height="44" />
      </div>
    </aside>
  );
}

export function ResetShell({ children }: { children: ReactNode }) {
  const theme = useResetTheme();
  const logo = `/reset-brand/postinet-${theme}.png`;
  return (
    <main className={styles.page} data-theme={theme}>
      <section className={styles.formColumn} aria-label="Account access">
        <header className={styles.header}>
          <Link href="/" className={styles.brand} aria-label="Postinet Content Flow home">
            <Image src={logo} alt="" width={600} height={200} sizes="118px" priority />
            <span className={styles.brandEdition}>Content Flow</span>
          </Link>
          <Link href="/help-center" className={styles.documentation}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 7v14m0-14C10.4 5.7 8.2 5 6 5c-1.3 0-2.5.2-3.5.6v14C3.6 19.2 4.8 19 6 19c2.2 0 4.4.7 6 2m0-14c1.6-1.3 3.8-2 6-2 1.3 0 2.5.2 3.5.6v14c-1.1-.4-2.3-.6-3.5-.6-2.2 0-4.4.7-6 2" />
            </svg>
            Documentation
          </Link>
        </header>
        <div className={styles.formContent}>{children}</div>
        <footer className={styles.footer}>
          <nav className={styles.footerLinks} aria-label="Legal information">
            <Link className={styles.textLink} href="/terms">Terms of Service</Link>
            <Link className={styles.textLink} href="/privacy">Privacy Policy</Link>
          </nav>
        </footer>
      </section>
      <Tips logo={logo} />
    </main>
  );
}
