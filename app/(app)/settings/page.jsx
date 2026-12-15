"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import * as XLSX from "xlsx";
import { AlertTriangle, Building2, FileText, KeyRound, RefreshCw, ScrollText, ShieldCheck, Tags, Trash2, Upload } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, PasswordInput, Select, Textarea } from "@/components/ui/input";
import { api, useCompany } from "@/components/company-context";
import { NoCompanySelected } from "@/components/empty-state";
import { BackupCard, ResetCard } from "@/components/backup-card";
import { useToast } from "@/components/ui/toast";

function Section({ icon: Icon, eyebrow, title, hint, badge, className = "", iconClassName = "bg-primary/10 text-primary", children }) {
  return (
    <Card className={`h-full flex flex-col rounded-2xl border bg-card shadow-sm transition-shadow hover:shadow-md ${className}`}>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className={`rounded-xl p-2.5 shrink-0 ${iconClassName}`}>
            <Icon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            {eyebrow && <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{eyebrow}</div>}
            <CardTitle className="text-base font-semibold mt-0.5">{title}</CardTitle>
            {hint && <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>}
          </div>
        </div>
        {badge ? <div className="shrink-0">{badge}</div> : null}
      </CardHeader>
      <CardContent className="flex-1 flex flex-col justify-between space-y-3">{children}</CardContent>
    </Card>
  );
}

function StatusPill({ tone = "muted", children }) {
  const styles = {
    green: "bg-emerald-100 text-emerald-800",
    amber: "bg-amber-100 text-amber-800",
    blue: "bg-sky-100 text-sky-800",
    muted: "bg-muted text-muted-foreground"
  };
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${styles[tone] || styles.muted}`}>{children}</span>;
}

/** Gemini key for the optional AI purchase-bill reader. Stored encrypted on this PC. */
function GeminiKey() {
  const [status, setStatus] = useState({ hasKey: false, maskedKey: "" });
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api("/api/settings/ai").then(setStatus).catch(() => {}); }, []);

  async function run(fn) {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); }
    catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(false); }
  }

  const save = (e) => { e.preventDefault(); run(async () => {
    const res = await api("/api/settings/ai", { method: "POST", body: JSON.stringify({ apiKey: key }) });
    setStatus(res); setKey("");
    return res.message;
  }); };
  const test = () => run(async () => (await api("/api/settings/ai/test", { method: "POST", body: JSON.stringify({ apiKey: key || undefined }) })).message);
  const remove = () => confirm("Remove the Gemini API key? AI bill reading stops until a new key is added.") && run(async () => {
    const res = await api("/api/settings/ai", { method: "DELETE" });
    setStatus(res);
    return res.message;
  });

  return (
    <Section
      icon={KeyRound}
      eyebrow="Automation"
      title="Gemini AI bill reader"
      hint="Reads purchase bills from PDF or photo. Needs internet only while reading."
      className="md:col-span-6 xl:col-span-4"
      iconClassName="bg-amber-500/15 text-amber-700"
      badge={status.hasKey ? <StatusPill tone="green">Active</StatusPill> : <StatusPill>Off</StatusPill>}
    >
      <div className="space-y-2.5">
        <p className="text-xs text-muted-foreground">
          {status.hasKey ? <>Saved key: <b className="text-foreground font-mono">{status.maskedKey}</b></> : "No API key saved yet. Create a free key at aistudio.google.com/app/apikey and paste it below."}
        </p>
        <form onSubmit={save} className="space-y-2">
          <PasswordInput
            placeholder="Paste Gemini API key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || key.trim().length < 10}>Save</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy || (!key && !status.hasKey)} onClick={test}>Test</Button>
            {status.hasKey && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={remove}>Remove</Button>}
          </div>
        </form>
      </div>
      {msg && <p className={`text-xs ${msg.ok ? "text-emerald-700" : "text-destructive"}`}>{msg.text}</p>}
    </Section>
  );
}

const LOGIN_DURATION_PRESETS = [
  { value: "none", label: "None (Don't ask for login)" },
  { value: "1", label: "Every 1 day" },
  { value: "3", label: "Every 3 days" },
  { value: "7", label: "Every 7 days (default)" },
  { value: "15", label: "Every 15 days" },
  { value: "30", label: "Every 30 days" },
  { value: "90", label: "Every 90 days" },
  { value: "custom", label: "Custom days…" }
];

const PRESET_DAY_VALUES = new Set(["none", "1", "3", "7", "15", "30", "90"]);

/** Controls whether login is required and after how many days the user must sign in again. */
function LoginFrequencyCard() {
  const toast = useToast();
  const [saved, setSaved] = useState(null);
  const [choice, setChoice] = useState("7");
  const [customDays, setCustomDays] = useState("10");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api("/api/settings/auth")
      .then((r) => {
        const val = r?.sessionDays === "none" ? "none" : String(r?.sessionDays ?? 7);
        setSaved(r?.sessionDays ?? 7);
        if (PRESET_DAY_VALUES.has(val)) {
          setChoice(val);
        } else {
          setChoice("custom");
          setCustomDays(val);
        }
      })
      .catch(() => {});
  }, []);

  const targetValue = choice === "none" ? "none" : (choice === "custom" ? Math.floor(Number(customDays)) : Number(choice));
  const unchanged = saved !== null && (saved === "none" ? targetValue === "none" : Number(saved) === Number(targetValue));

  async function save(e) {
    e.preventDefault();
    if (choice !== "none" && (!Number.isFinite(targetValue) || targetValue < 1 || targetValue > 3650)) {
      return toast({ type: "error", title: "Invalid duration", message: "Enter 1 to 3650 days, or choose None." });
    }
    setBusy(true);
    try {
      const r = await api("/api/settings/auth", {
        method: "PUT",
        body: JSON.stringify({ sessionDays: targetValue })
      });
      setSaved(r.sessionDays);
      toast({ type: "success", title: "Login setting saved", message: r.message });
    } catch (err) {
      toast({ type: "error", title: "Could not save", message: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      icon={ShieldCheck}
      eyebrow="Security"
      title="Login & session duration"
      hint="Choose how many days before login is asked again, or pick None so login is never asked."
      className="md:col-span-3 xl:col-span-5"
      iconClassName="bg-sky-500/15 text-sky-700"
      badge={
        saved === "none" ? <StatusPill tone="amber">OFF</StatusPill>
          : saved ? <StatusPill tone="green">Every {saved}d</StatusPill>
          : null
      }
    >
      <p className="text-xs text-muted-foreground">
        {saved === "none"
          ? "Login prompt is OFF — the app opens directly without asking for your password."
          : saved
            ? <>Login prompt is <b className="text-foreground">ON</b> — asks to sign in again every <b className="text-foreground">{saved} day{Number(saved) === 1 ? "" : "s"}</b>.</>
            : "Loading…"}
      </p>
      <form onSubmit={save} className="flex flex-wrap items-end gap-2">
        <label className="text-xs flex-1 min-w-[190px]">
          <span className="block text-muted-foreground mb-1">Ask for login after</span>
          <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
            {LOGIN_DURATION_PRESETS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </Select>
        </label>
        {choice === "custom" && (
          <label className="text-xs">
            <span className="block text-muted-foreground mb-1">Days</span>
            <Input
              type="number"
              min={1}
              max={3650}
              step={1}
              className="w-24"
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
            />
          </label>
        )}
        <Button type="submit" size="sm" disabled={busy || saved === null || unchanged}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </form>
    </Section>
  );
}

/** Recovery code for the password reset on the login page. Stored hashed, so a new one is made and shown once. */
function RecoveryCode() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function regenerate() {
    if (!confirm("Make a new recovery code? The old one will stop working.")) return;
    setBusy(true); setErr("");
    try { setCode((await api("/api/auth/recovery-code", { method: "POST" })).recoveryCode); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  }

  return (
    <Section
      icon={KeyRound}
      eyebrow="Security"
      title="Recovery code"
      hint="Used to reset your password if you forget it. Shown only once, so write it down."
      className="md:col-span-3 xl:col-span-3"
      iconClassName="bg-sky-500/15 text-sky-700"
    >
      <div className="space-y-2">
        {code && <p className="rounded-lg border bg-muted/50 px-3 py-2 text-center font-mono text-sm font-semibold tracking-wider select-all">{code}</p>}
        {err && <p className="text-xs text-destructive">{err}</p>}
      </div>
      <div>
        <Button size="sm" variant="outline" disabled={busy} onClick={regenerate}>{code ? "Make another code" : "Make new recovery code"}</Button>
      </div>
    </Section>
  );
}

/** Checks GitHub for a newer BillBharat and installs it on request. Desktop app only. */
function UpdateCard() {
  const [desktop, setDesktop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { setDesktop(Boolean(window.billbharatDesktop)); }, []);

  async function check() {
    setBusy(true); setMsg(null);
    try {
      const r = await window.billbharatDesktop.checkForUpdates();
      if (r.status === "latest") setMsg({ ok: true, text: `You have the latest version (${r.version}).` });
      else if (r.status === "dev") setMsg({ ok: true, text: "Updates are checked in the installed app only." });
      else if (r.status === "error") setMsg({ ok: false, text: `Could not check for updates: ${r.message}` });
      else if (r.status === "available") {
        if (!confirm(`Version ${r.version} is available. Download it and restart BillBharat now? Your books are kept.`)) {
          setMsg({ ok: true, text: `Version ${r.version} is available. Press Check again to install it.` });
          return;
        }
        setMsg({ ok: true, text: `Downloading version ${r.version}…` });
        const i = await window.billbharatDesktop.installUpdate();
        if (i.status === "error") setMsg({ ok: false, text: `Update failed: ${i.message}` });
      }
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(false); }
  }

  return (
    <Section
      icon={RefreshCw}
      eyebrow="App"
      title="Updates"
      hint="Looks for a newer BillBharat on GitHub. Your books are never changed by an update."
      className="md:col-span-6 xl:col-span-3"
      badge={<StatusPill tone={desktop ? "blue" : "muted"}>{desktop ? "Desktop" : "Browser"}</StatusPill>}
    >
      {msg && <p className={`text-xs ${msg.ok ? "text-emerald-700" : "text-destructive"}`}>{msg.text}</p>}
      <div>
        {desktop
          ? <Button size="sm" variant="outline" disabled={busy} onClick={check}>{busy ? "Checking…" : "Check for updates"}</Button>
          : <p className="text-xs text-muted-foreground">Auto-updates work in the installed desktop app only.</p>}
      </div>
    </Section>
  );
}

const TERMS_EXAMPLE = [
  "Payment is to be made by Payee's A/C Cheque/D.D/Neft/Rtgs.",
  "Interest @ 24% will be charged if bill not paid till Due Date.",
  "Our responsibility ceases the moment goods leave our premises.",
  "Subject To Mumbai Jurisdiction."
].join("\n");

/** The company's terms & conditions, printed numbered at the foot of every invoice. */
function TermsEditor() {
  const { active, refresh } = useCompany();
  const [text, setText] = useState(active.termsAndConditions || "");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setText(active.termsAndConditions || ""); }, [active.id, active.termsAndConditions]);

  async function save(e) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await api(`/api/companies/${active.id}`, { method: "PUT", body: JSON.stringify({ termsAndConditions: text.trim() }) });
      await refresh();
      setMsg({ ok: true, text: "Terms saved. New invoice PDFs use them." });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    finally { setBusy(false); }
  }

  return (
    <Section
      icon={ScrollText}
      eyebrow="Documents"
      title="Terms & Conditions"
      hint="One term per line; they are numbered 1, 2, 3… on the invoice."
      className="md:col-span-6 xl:col-span-5"
    >
      <form onSubmit={save} className="flex-1 flex flex-col justify-between space-y-2.5">
        <Textarea rows={5} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={TERMS_EXAMPLE} />
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={busy || text.trim() === (active.termsAndConditions || "").trim()}>{busy ? "Saving…" : "Save terms"}</Button>
          {msg && <span className={`text-xs ${msg.ok ? "text-emerald-700" : "text-destructive"}`}>{msg.text}</span>}
        </div>
      </form>
    </Section>
  );
}

/** Master product names: what the AI reader maps supplier wording onto. */
function ProductNames() {
  const toast = useToast();
  const [list, setList] = useState([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  const load = () => api("/api/product-mappings").then((l) => setList(l || [])).catch(() => setList([]));
  useEffect(() => { load(); }, []);

  async function add(e) {
    e.preventDefault();
    const items = [...new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))];
    if (!items.length) return;
    setBusy(true);
    try {
      await api("/api/product-mappings", { method: "POST", body: JSON.stringify({ items }) });
      setText("");
      await load();
    } catch (err) { toast({ type: "error", title: "Failed", message: err.message }); }
    finally { setBusy(false); }
  }

  async function remove(id) {
    if (!confirm("Remove this product name?")) return;
    try {
      await api(`/api/product-mappings/${id}`, { method: "DELETE" });
      setList((prev) => prev.filter((m) => m.id !== id));
    } catch (err) { toast({ type: "error", title: "Failed", message: err.message }); }
  }

  /** CSV of names: the column headed name/product/item, else the first column. Only names not already listed are added. */
  async function importCsv(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // so choosing the same file again still fires
    if (!file) return;
    setBusy(true);
    try {
      const wb = XLSX.read(await file.text(), { type: "string" });
      const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: false });
      const headers = ["name", "product", "productname", "item", "itemname"];
      const head = (grid[0] || []).map((h) => String(h).replace(/^﻿/, "").trim().toLowerCase());
      const named = head.findIndex((h) => headers.includes(h));
      const body = named >= 0 ? grid.slice(1) : grid;
      const names = body.map((r) => String(r[named >= 0 ? named : 0] ?? "").replace(/^﻿/, "").trim()).filter(Boolean);
      if (names.length > 5000) return toast({ type: "error", title: "Too many names", message: "Import at most 5000 names at a time." });

      const known = new Set(list.map((m) => String(m.realName || "").trim().toLowerCase()));
      const items = [];
      for (const n of names) {
        const key = n.toLowerCase();
        if (known.has(key)) continue;
        known.add(key);
        items.push(n);
      }
      if (items.length === 0) return toast({ type: "info", title: "No new names", message: `All ${names.length} name(s) in the file are already listed or repeated.` });
      await api("/api/product-mappings", { method: "POST", body: JSON.stringify({ items }) });
      const skipped = names.length - items.length;
      toast({ type: "success", title: `${items.length} name(s) added`, message: skipped ? `${skipped} already listed or repeated, skipped.` : undefined });
      await load();
    } catch (err) {
      toast({ type: "error", title: "Import failed", message: err.message });
    } finally { setBusy(false); }
  }

  return (
    <Section
      icon={Tags}
      eyebrow="AI Matching"
      title="Product master names"
      hint="One name per line, or import a CSV. The AI reader matches supplier wording onto these."
      className="md:col-span-3 xl:col-span-4"
      badge={<StatusPill>{list.length} saved</StatusPill>}
    >
      <div className="space-y-2.5">
        <form onSubmit={add} className="space-y-2">
          <Textarea rows={3} placeholder={"TMT Bar 12mm\nCement OPC 53"} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>{busy ? "Adding…" : "Add names"}</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload className="h-3.5 w-3.5 mr-1" /> Import CSV
            </Button>
          </div>
        </form>
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={importCsv} />
        {list.length > 0 && (
          <ul className="max-h-44 overflow-auto divide-y rounded-lg border text-sm">
            {list.map((m) => (
              <li key={m.id} className="flex items-center justify-between px-3 py-1.5">
                <span className="truncate pr-2">{m.realName}{m.systemName && m.systemName !== m.realName ? <span className="text-muted-foreground"> → {m.systemName}</span> : null}</span>
                <button onClick={() => remove(m.id)} className="text-muted-foreground hover:text-destructive shrink-0" aria-label={`Remove ${m.realName}`}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

/** Company default for the low-stock alert. Items with their own threshold keep it. */
function LowStockCard() {
  const toast = useToast();
  const { active } = useCompany();
  const [saved, setSaved] = useState(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!active?.id) return;
    api("/api/settings/low-stock").then((r) => { setSaved(r.threshold); setValue(String(r.threshold)); }).catch(() => {});
  }, [active?.id]);

  async function save(e) {
    e.preventDefault();
    const n = Number(value);
    if (value.trim() === "" || !Number.isFinite(n) || n < 0) return toast({ type: "error", title: "Enter 0 or more" });
    setBusy(true);
    try {
      const r = await api("/api/settings/low-stock", { method: "PUT", body: JSON.stringify({ threshold: n }) });
      setSaved(r.threshold);
      setValue(String(r.threshold));
      toast({ type: "success", title: "Low stock threshold saved" });
    } catch (err) {
      toast({ type: "error", title: "Could not save", message: err.message });
    } finally { setBusy(false); }
  }

  return (
    <Section
      icon={AlertTriangle}
      eyebrow="Inventory"
      title="Low stock alert"
      hint="Default threshold when an item's own threshold is 0."
      className="md:col-span-3 xl:col-span-3"
      iconClassName="bg-amber-500/15 text-amber-700"
      badge={saved !== null ? <StatusPill tone={saved > 0 ? "amber" : "muted"}>{saved > 0 ? `${saved} units` : "Off"}</StatusPill> : null}
    >
      <div className="space-y-2">
        <div className="rounded-xl border bg-muted/30 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Current default</div>
          <div className="text-xl font-bold mt-0.5">{saved > 0 ? `${saved} units` : "Off"}</div>
        </div>
        <form onSubmit={save} className="flex flex-wrap items-end gap-2">
          <label className="text-xs flex-1 min-w-[110px]">
            <span className="block text-muted-foreground mb-1">Default level (units)</span>
            <Input type="number" min="0" step="any" value={value} onChange={(e) => setValue(e.target.value)} aria-describedby="low-stock-help" />
          </label>
          <Button type="submit" size="sm" disabled={busy || value === String(saved ?? "")}>{busy ? "Saving…" : "Save"}</Button>
        </form>
      </div>
      <p id="low-stock-help" className="text-xs text-muted-foreground">Set 0 to turn off. Per-item thresholds in Inventory still win.</p>
    </Section>
  );
}

export default function SettingsPage() {
  const { active } = useCompany();
  if (!active) return <NoCompanySelected />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted-foreground">Manage company branding, security, AI bill reading, backups and defaults.</p>
        </div>
        <div className="flex items-center gap-2 rounded-full border bg-card px-3.5 py-1.5 text-xs shadow-sm">
          <Building2 className="h-3.5 w-3.5 text-primary" />
          <span className="font-medium">{active.name}</span>
          <span className="text-muted-foreground">· {active.gstNumber || "Non-GST"}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-6 xl:grid-cols-12 gap-4 items-stretch">
        {/* Row 1 (md: 3+3, 6 | xl: 5+4+3) */}
        <Section
          icon={Building2}
          eyebrow="Workspace"
          title="Company details"
          hint={`GSTIN, PAN, address, logo and bank details of ${active.name}.`}
          className="md:col-span-3 xl:col-span-5 bg-gradient-to-br from-primary/[0.04] via-card to-card"
        >
          <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
            {active.gstNumber && <span className="rounded-md border bg-background px-2 py-0.5 font-mono">{active.gstNumber}</span>}
            {active.state && <span className="rounded-md border bg-background px-2 py-0.5">{active.state}</span>}
            {active.phone && <span className="rounded-md border bg-background px-2 py-0.5">{active.phone}</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/settings/company"><Button size="sm">Edit company details</Button></Link>
            <Link href="/companies"><Button size="sm" variant="outline">All companies</Button></Link>
          </div>
        </Section>

        <Section
          icon={FileText}
          eyebrow="Documents"
          title="Invoice templates"
          hint="Choose what each PDF prints and customize labels with a live preview."
          className="md:col-span-3 xl:col-span-4"
        >
          <p className="text-xs text-muted-foreground">Separate layouts &amp; number series per document type.</p>
          <div className="flex flex-wrap gap-2">
            <Link href="/settings/invoice-template?type=invoice"><Button size="sm" variant="outline">Tax invoice template</Button></Link>
            <Link href="/settings/invoice-template?type=quotation"><Button size="sm" variant="outline">Quotation template</Button></Link>
          </div>
        </Section>

        <UpdateCard />

        {/* Row 2 (md: 3+3, 6 | xl: 5+3+4) */}
        <LoginFrequencyCard />
        <RecoveryCode />
        <GeminiKey />

        {/* Row 3 (md: 6, 3+3 | xl: 5+4+3) */}
        <TermsEditor />
        <ProductNames />
        <LowStockCard />

        {/* Row 4 (md: 6, 6 | xl: 8+4) */}
        <div className="md:col-span-6 xl:col-span-8">
          <BackupCard />
        </div>
        <div className="md:col-span-6 xl:col-span-4">
          <ResetCard />
        </div>
      </div>
    </div>
  );
}
