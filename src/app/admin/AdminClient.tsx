"use client";

import { useCallback, useEffect, useState } from "react";

/* Admin gate for the photo archive. A correct password sets an HttpOnly
   cookie signed for one year; while it is present the lightbox grows a
   Download button (only there — never on the cards). */

type State = "checking" | "anon" | "admin";

export default function AdminClient() {
  const [state, setState] = useState<State>("checking");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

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
      <div className="admin-frame">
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
            <p className="admin-note">
              session active — this device stays signed in for one year.
            </p>
            <p className="admin-note dim">
              Open a photo and use Download in the opened view.
            </p>
            <a className="admin-btn" href="/">
              open archive
            </a>
            <button className="admin-quiet" type="button" onClick={signOut} disabled={busy}>
              sign out
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
