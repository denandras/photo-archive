"use client";

import { useCallback, useEffect, useState } from "react";

/* Admin gate for the photo archive. A correct password sets an HttpOnly
   cookie signed for one year; while it is present the lightbox grows a
   Download button (only there — never on the cards) and this page doubles as
   the owner's dashboard: the unlisted share links with copy / open. */

type State = "checking" | "anon" | "admin";

type Ready = {
  folder: string;
  photos: number;
  span: string;
  suggested: string;
  line: string;
};

type Share = {
  slug: string;
  folder: string;
  photos: number;
  first: string | null;
  last: string | null;
  url: string;
};

function span(s: Share): string {
  if (!s.first) return "no dates";
  if (!s.last || s.last === s.first) return s.first;
  return `${s.first} → ${s.last}`;
}

export default function AdminClient() {
  const [state, setState] = useState<State>("checking");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shares, setShares] = useState<Share[] | null>(null);
  const [ready, setReady] = useState<Ready[] | null>(null);
  const [copied, setCopied] = useState<string>("");
  const [copiedFolder, setCopiedFolder] = useState<string>("");

  useEffect(() => {
    let alive = true;
    fetch("/api/admin/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => alive && setState(d?.admin ? "admin" : "anon"))
      .catch(() => alive && setState("anon"));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (state !== "admin") return;
    let alive = true;
    fetch("/api/admin/shares", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { shares: [] }))
      .then((d) => {
        if (!alive) return;
        setShares(Array.isArray(d?.shares) ? d.shares : []);
        setReady(Array.isArray(d?.ready) ? d.ready : []);
      })
      .catch(() => {
        if (!alive) return;
        setShares([]);
        setReady([]);
      });
    return () => {
      alive = false;
    };
  }, [state]);

  /* The clipboard API needs a secure context (https / localhost); on a plain
     http LAN address it is missing, so fall back to the legacy copy command. */
  const copy = useCallback(async (url: string, kind?: string) => {
    const full = /^https?:\/\//.test(url) ? url : `${window.location.origin}${url}`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(full);
      ok = true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = full;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      document.body.removeChild(ta);
    }
    setCopied(kind === "folder" ? "__line__" : url);
    setCopiedFolder(kind === "folder" ? url : "");
    window.setTimeout(() => {
      setCopied("");
      setCopiedFolder("");
    }, 4000);
  }, []);

  const signIn = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (busy || !password) return;
      setBusy(true);
      setError("");
      try {
        const r = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) {
          setPassword("");
          setState("admin");
        } else {
          setError(d?.error || "Sign in failed");
        }
      } catch {
        setError("Network error — try again");
      } finally {
        setBusy(false);
      }
    },
    [busy, password]
  );

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await fetch("/api/admin/logout", { method: "POST" });
    } catch {
      /* cookie clearing is best-effort; a reload re-checks anyway */
    }
    setBusy(false);
    setState("anon");
  }, []);

  return (
    <main className="admin-page">
      <div className={`admin-frame${state === "admin" ? " wide" : ""}`}>
        <span className="corner tl" />
        <span className="corner tr" />
        <span className="corner bl" />
        <span className="corner br" />

        <h1 className="admin-title">admin</h1>
        <p className="admin-sub">photo archive</p>

        {state === "checking" && <p className="admin-note">checking session…</p>}

        {state === "anon" && (
          <form className="admin-form" onSubmit={signIn}>
            <label className="admin-label" htmlFor="admin-pw">
              password
            </label>
            <input
              id="admin-pw"
              className="admin-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError("");
              }}
              autoFocus
            />
            {error && <p className="admin-error">{error}</p>}
            <button className="admin-btn" type="submit" disabled={busy || !password}>
              {busy ? "signing in…" : "sign in"}
            </button>
          </form>
        )}

        {state === "admin" && (
          <div className="admin-form">
            <div className="admin-shares-head">
              <span className="admin-label">shared folders</span>
              <span className="admin-count">
                {shares ? shares.length : "—"}
              </span>
            </div>

            {shares === null && <p className="admin-note dim">loading…</p>}

            {shares !== null && shares.length === 0 && (
              <p className="admin-note dim">
                no share pages yet — add a folder line to share-list.txt in the
                bucket and the next sync publishes it here.
              </p>
            )}

            {shares !== null && shares.length > 0 && (
              <ul className="admin-share-list">
                {shares.map((s) => (
                  <li key={s.slug} className="admin-share">
                    <div className="admin-share-main">
                      <a className="admin-share-slug" href={`/s/${s.slug}`}>
                        /s/{s.slug}
                      </a>
                      <span className="admin-share-folder">{s.folder}</span>
                    </div>
                    <div className="admin-share-meta">
                      <span>{s.photos} photo{s.photos === 1 ? "" : "s"}</span>
                      <span className="admin-share-dot" />
                      <span>{span(s)}</span>
                    </div>
                    <div className="admin-share-actions">
                      <button
                        type="button"
                        className="admin-chip"
                        onClick={() => copy(`/s/${s.slug}`)}
                      >
                        {copied === `/s/${s.slug}` ? "copied" : "copy link"}
                      </button>
                      <a
                        className="admin-chip"
                        href={`/api/share/${encodeURIComponent(s.slug)}/download`}
                      >
                        zip
                      </a>
                      <a className="admin-chip" href={`/s/${s.slug}`} target="_blank" rel="noreferrer">
                        open
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="admin-shares-head admin-ready-head">
              <span className="admin-label">ready to share</span>
              <span className="admin-count">
                {ready ? ready.length : "—"}
              </span>
            </div>

            {ready === null && <p className="admin-note dim">loading…</p>}

            {ready !== null && ready.length === 0 && (
              <p className="admin-note dim">
                no new folders — every date folder is already public or already
                shared.
              </p>
            )}

            {ready !== null && ready.length > 0 && (
              <ul className="admin-share-list">
                {ready.map((f) => (
                  <li key={f.folder} className="admin-share">
                    <div className="admin-share-main">
                      <span className="admin-share-slug">{f.folder}</span>
                      <span className="admin-share-folder">
                        {f.photos} photo{f.photos === 1 ? "" : "s"}
                        {f.suggested ? ` · becomes /s/${f.suggested}` : ""}
                      </span>
                    </div>
                    <div className="admin-share-meta">
                      <span>{f.span}</span>
                    </div>
                    <div className="admin-share-actions">
                      <button
                        type="button"
                        className="admin-chip"
                        onClick={() => copy(f.line, "folder")}
                      >
                        {copied === "__line__" && copiedFolder === f.folder
                          ? "copied — paste into share-list.txt"
                          : "copy share line"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="admin-guide">
              <span className="admin-label">how sharing works</span>
              <ol className="admin-steps">
                <li>
                  A folder on the archive grid is public. Everything else
                  stays off it — a folder name ending in <code>.p</code> is
                  private everywhere, never viewable and never shareable.
                </li>
                <li>
                  An unlisted share page shows one folder to anyone holding
                  the link, and nothing on the archive grid.
                </li>
                <li>
                  To hand out a roll without publishing it: upload it as its
                  own folder, then copy its share line below into
                  <code>share-list.txt</code> in the bucket.
                </li>
                <li>
                  The next sync (every 15 minutes) builds the page; it appears
                  above with a copy-link, a whole-folder zip and its photos
                  open to whoever you send the link to.
                </li>
              </ol>
            </div>

            <div className="admin-actions">
              <a className="admin-btn" href="/">
                open archive
              </a>
              <button className="admin-quiet" type="button" onClick={signOut} disabled={busy}>
                sign out
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
