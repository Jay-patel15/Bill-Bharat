"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, PasswordInput } from "@/components/ui/input";

const RECENT_LOGINS_KEY = "bb_recent_logins";

function readRecentLogins() {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(RECENT_LOGINS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((u) => u && typeof u.email === "string" && u.email) : [];
  } catch {
    return [];
  }
}

function mergeSuggestions(serverUsers, recentUsers) {
  const seen = new Set();
  const out = [];
  for (const item of [...recentUsers, ...serverUsers]) {
    const email = String(item?.email || "").trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name: String(item?.name || "").trim() });
  }
  return out.slice(0, 5);
}

export default function LoginPage() {
  const router = useRouter();
  const params = useSearchParams();
  const passwordRef = useRef(null);
  const [form, setForm] = useState({ email: "", password: "" });
  const [suggestions, setSuggestions] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const recent = readRecentLogins();
    setSuggestions(mergeSuggestions([], recent));
    fetch("/api/auth/login", { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (json?.ok && Array.isArray(json.data?.users)) {
          setSuggestions(mergeSuggestions(json.data.users, recent));
        }
      })
      .catch(() => {});
  }, []);

  function pickSuggestion(email) {
    setForm((f) => ({ ...f, email }));
    passwordRef.current?.focus();
  }

  async function onSubmit(e) {
    e.preventDefault();
    setError(""); setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form)
      });
      const text = await res.text();
      let json = {};
      try {
        json = JSON.parse(text);
      } catch (e) {
        throw new Error(`Server error (${res.status}). Check Vercel logs or environment variables.`);
      }
      if (!res.ok || !json.ok) throw new Error(json.error || "Login failed");

      try {
        const loggedUser = { email: String(json.data?.email || form.email).trim().toLowerCase(), name: json.data?.name || "" };
        const nextRecent = mergeSuggestions([loggedUser], readRecentLogins());
        window.localStorage.setItem(RECENT_LOGINS_KEY, JSON.stringify(nextRecent));
      } catch {}

      const next = params.get("next") || "/dashboard";
      router.replace(next);
      router.refresh();
    } catch (e) {
      setError(e.message);
    } finally { setLoading(false); }
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Welcome back</CardTitle>
        <CardDescription>Sign in to your BillBharat account.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="space-y-4">
          {suggestions.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">Suggested login</div>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((s) => {
                  const selected = form.email.trim().toLowerCase() === s.email;
                  return (
                    <button
                      key={s.email}
                      type="button"
                      onClick={() => pickSuggestion(s.email)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${
                        selected
                          ? "border-primary bg-primary/10 text-primary font-medium"
                          : "border-input bg-muted/40 hover:bg-accent text-foreground"
                      }`}
                    >
                      <User className="h-3.5 w-3.5 shrink-0" />
                      <span>{s.name ? `${s.name} (${s.email})` : s.email}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <Field label="Email">
            <Input
              type="email"
              name="email"
              autoComplete="username"
              list="login-email-suggestions"
              required
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
            <datalist id="login-email-suggestions">
              {suggestions.map((s) => (
                <option key={s.email} value={s.email}>{s.name || s.email}</option>
              ))}
            </datalist>
          </Field>
          <Field label="Password">
            <PasswordInput
              ref={passwordRef}
              name="password"
              autoComplete="current-password"
              required
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </Field>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button className="w-full" disabled={loading} type="submit">
            {loading ? "Signing in…" : "Sign in"}
          </Button>
        </form>

        <div className="mt-4 flex items-center justify-between text-sm">
          <Link href="/reset-password" className="text-primary hover:underline">Forgot password?</Link>
          <Link href="/signup" className="text-primary hover:underline">Create account</Link>
        </div>
      </CardContent>
    </Card>
  );
}
