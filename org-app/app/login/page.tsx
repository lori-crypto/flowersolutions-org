"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, REMEMBER_KEY } from "@/lib/supabaseClient";
import { useI18n } from "@/lib/i18n";
import { fetchMyCaps, routeForCaps } from "@/lib/TopNav";

export default function LoginPage() {
  const { t } = useI18n();
  const router = useRouter();

  // Ha már be vagy jelentkezve (pl. vissza-gesztussal kerültél ide),
  // azonnal az első elérhető modulra irányítunk.
  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session) {
        const caps = await fetchMyCaps();
        router.replace(routeForCaps(caps) ?? "/tabla");
      }
    });
  }, [router]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(""); setOk("");
    try { localStorage.setItem(REMEMBER_KEY, remember ? "1" : "0"); } catch {}
    const loginEmail = email.trim();
    if (!loginEmail.includes("@")) {
      // telefonszámmal is lehet: a szerver egy lépésben ellenőrzi a szám + jelszó párost,
      // és kész munkamenetet ad vissza (az email címet nem adja ki) — /api/login-phone
      let j: { access_token?: string; refresh_token?: string } | null = null;
      let status = 0;
      try {
        const r = await fetch("/api/login-phone", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: loginEmail, password }),
        });
        status = r.status;
        j = await r.json().catch(() => null);
      } catch { /* hálózati hiba: lent általános hibaüzenet */ }
      if (status !== 200 || !j?.access_token || !j?.refresh_token) {
        setBusy(false); setErr(t(status === 429 ? "login_rate" : "login_error")); return;
      }
      const { error } = await supabase.auth.setSession({
        access_token: j.access_token, refresh_token: j.refresh_token,
      });
      setBusy(false);
      if (error) { setErr(t("login_error")); return; }
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email: loginEmail, password });
      setBusy(false);
      if (error) { setErr(t("login_error")); return; }
    }
    const caps = await fetchMyCaps();
    router.replace(routeForCaps(caps) ?? "/tabla");
  }

  async function forgot() {
    if (!email) { setErr(t("email") + "?"); return; }
    setErr(""); setOk("");
    // a linkről az új-jelszó oldalra jöjjön vissza (a Supabase Redirect URL listában engedélyezve kell legyen)
    await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/login/uj-jelszo`,
    });
    setOk(t("reset_sent"));
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={signIn}>
        <h1>FS Org</h1>
        <div className="sub">Flower Solutions — {t("login_title")}</div>
        <label>{t("login_id")}</label>
        {/* type="text": the field also takes a phone number; type="email" made the browser refuse it */}
        <input type="text" inputMode="email" value={email} onChange={e => setEmail(e.target.value)}
               autoComplete="username" autoCapitalize="none" spellCheck={false} required />
        <label>{t("password")}</label>
        <div className="pw-wrap">
          <input type={showPw ? "text" : "password"} value={password}
                 onChange={e => setPassword(e.target.value)}
                 autoComplete="current-password" required />
          <button type="button" className="pw-eye" aria-label={t("show_pw")}
                  title={t("show_pw")} onClick={() => setShowPw(v => !v)}>
            {showPw ? "🙈" : "👁"}
          </button>
        </div>
        <label className="remember-row">
          <input type="checkbox" checked={remember}
                 onChange={e => setRemember(e.target.checked)} />
          {t("remember_me")}
        </label>
        <button className="btn" type="submit" disabled={busy}>
          {busy ? t("signing_in") : t("sign_in")}
        </button>
        {err && <div className="err">{err}</div>}
        {ok && <div className="ok">{ok}</div>}
        <button type="button" className="forgot" onClick={forgot}>{t("forgot")}</button>
      </form>
    </div>
  );
}
