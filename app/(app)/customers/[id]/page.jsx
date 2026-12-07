"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, FileDown, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { api, useCompany } from "@/components/company-context";
import { useToast } from "@/components/ui/toast";
import { formatINR, formatDate, diffDays, STATES, DOCUMENT_TYPES } from "@/lib/utils";
import { navReplace } from "@/components/back-handler";
import { PdfPreview } from "@/components/pdf-preview";
import { LumpSumDialog } from "@/components/lump-sum-dialog";
import { oldestFirst } from "@/lib/payments";

export default function CustomerDetailPage({ params }) {
  const router = useRouter();
  const toast = useToast();
  const { active } = useCompany();
  const [customer, setCustomer] = useState(null);
  const [sales, setSales] = useState([]);
  const [payments, setPayments] = useState([]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [lumpOpen, setLumpOpen] = useState(false);
  // Print preview of one invoice PDF: { src, name } while open.
  const [preview, setPreview] = useState(null);

  async function load() {
    try {
      const c = await api(`/api/customers/${params.id}`);
      setCustomer(c);
      const allSales = await api("/api/sales");
      setSales(allSales.filter((s) => s.customerId === params.id));
      setPayments(await api(`/api/customers/${params.id}/payments`));
    } catch (e) {
      toast({ type: "error", title: "Could not load", message: e.message });
      navReplace(router, "/customers");
    }
  }
  useEffect(() => { if (active?.id) load(); }, [params.id, active?.id]);

  const filtered = useMemo(() => sales.filter((s) => {
    if (typeFilter !== "all" && (s.documentType || "Tax Invoice") !== typeFilter) return false;
    return [s.invoiceNumber, s.status, s.documentType].some((f) => (f || "").toLowerCase().includes(search.toLowerCase()));
  }), [sales, search, typeFilter]);

  const stats = useMemo(() => {
    const taxInvoices = sales.filter((s) => (s.documentType || "Tax Invoice") === "Tax Invoice");
    const billed = taxInvoices.reduce((t, s) => t + Number(s.total || 0), 0);
    const paid = taxInvoices.reduce((t, s) => t + Number(s.amountPaid || 0), 0);
    return {
      totalDocs: sales.length,
      billed,
      paid,
      outstanding: Math.max(0, billed - paid)
    };
  }, [sales]);

  // Open bills in pay order for the lump-sum preview: oldest first, with what each still owes.
  const lumpBills = sales
    .filter((s) => (s.documentType || "Tax Invoice") === "Tax Invoice")
    .map((s) => ({ id: s.id, number: s.invoiceNumber, date: s.invoiceDate, pending: Number(s.total || 0) - Number(s.amountPaid || 0) }))
    .filter((b) => b.pending > 0)
    .sort(oldestFirst);

  if (!customer) return <div className="text-sm text-muted-foreground">Loading…</div>;

  async function deletePayment(paymentId) {
    if (!confirm("Delete this payment entry? The invoice's paid amount and ledger will be updated.")) return;
    try {
      await api(`/api/payments/${paymentId}`, { method: "DELETE" });
      toast({ type: "success", title: "Payment entry deleted" });
      await load();
    } catch (e) {
      toast({ type: "error", title: "Failed to delete payment", message: e.message });
    }
  }

  // One amount settles the customer's invoices, oldest first; the server records each part.
  async function receiveLump(amount, method) {
    const r = await api(`/api/customers/${params.id}/lump-payment`, { method: "POST", body: JSON.stringify({ amount, method }) });
    await load();
    return r;
  }

  // Opens the payment's invoice with this payment loaded in its Record Payment box.
  function editPayment(p) {
    router.push(`/sales/${p.refId}?editPayment=${p.id}`);
  }

  async function saveEdits(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await api(`/api/customers/${params.id}`, { method: "PUT", body: JSON.stringify(customer) });
      toast({ type: "success", title: "Saved" });
      setEditing(false);
      await load();
    } catch (e) { toast({ type: "error", title: "Save failed", message: e.message }); }
    finally { setSaving(false); }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="text-2xl font-semibold">{customer.name}</h1>
            <p className="text-sm text-muted-foreground">{customer.gstNumber || "No GSTIN"} · {customer.phone || customer.email || ""}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setLumpOpen(true)} disabled={lumpBills.length === 0} title="One amount, applied to the oldest invoice first">
            <Banknote className="h-4 w-4" /> Receive lump sum
          </Button>
          <Button variant="outline" onClick={() => setEditing((s) => !s)}>{editing ? "Cancel" : "Edit"}</Button>
          <Link href={`/sales/create-invoice?customer=${customer.id}`}>
            <Button><Plus className="h-4 w-4" /> New invoice</Button>
          </Link>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Documents" value={stats.totalDocs} />
        <Stat label="Total billed" value={formatINR(stats.billed)} />
        <Stat label="Collected" value={formatINR(stats.paid)} accent="text-emerald-600" />
        <Stat label="Outstanding" value={formatINR(stats.outstanding)} accent="text-amber-600" />
      </div>

      {editing ? (
        <Card>
          <CardHeader><CardTitle>Edit customer</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={saveEdits} className="grid gap-4 md:grid-cols-2">
              <Field label="Name *"><Input required value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} /></Field>
              <Field label="Phone"><Input value={customer.phone || ""} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} /></Field>
              <Field label="Email"><Input type="email" value={customer.email || ""} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} /></Field>
              <Field label="GSTIN">
                <Input value={customer.gstNumber || ""} onChange={(e) => {
                  const v = e.target.value.toUpperCase();
                  setCustomer({ ...customer, gstNumber: v, stateCode: v.length >= 2 ? v.substring(0, 2) : customer.stateCode });
                }} />
              </Field>
              <Field label="State">
                <Select value={customer.stateCode || ""} onChange={(e) => {
                  const code = e.target.value;
                  const s = STATES.find(([c]) => c === code);
                  setCustomer({ ...customer, stateCode: code, state: s ? s[1] : "" });
                }}>
                  <option value="">—</option>
                  {STATES.map(([code, name]) => <option key={code} value={code}>{code} — {name}</option>)}
                </Select>
              </Field>
              <Field label="Credit limit (₹)">
                <Input type="number" min={0} value={customer.creditLimit || 0} onChange={(e) => setCustomer({ ...customer, creditLimit: Number(e.target.value) })} />
              </Field>
              <div className="md:col-span-2">
                <Field label="Address">
                  <Textarea rows={2} value={customer.address || ""} onChange={(e) => setCustomer({ ...customer, address: e.target.value })} />
                </Field>
              </div>
              <div className="md:col-span-2 flex justify-end">
                <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Contact</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              <Row label="Phone" value={customer.phone || "—"} />
              <Row label="Email" value={customer.email || "—"} />
              <Row label="Address" value={customer.address || "—"} />
              <Row label="State" value={`${customer.state || "—"}${customer.stateCode ? ` (${customer.stateCode})` : ""}`} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Tax</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              <Row label="GSTIN" value={customer.gstNumber || "—"} />
              <Row label="Credit limit" value={formatINR(customer.creditLimit || 0)} />
              <Row label="Outstanding" value={formatINR(stats.outstanding)} />
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-3 flex-wrap">
          <CardTitle>Bills & documents ({filtered.length})</CardTitle>
          <div className="flex gap-2">
            <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="max-w-[180px]">
              <option value="all">All types</option>
              {DOCUMENT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.value}</option>)}
            </Select>
            <Input placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
          </div>
        </CardHeader>
        <CardContent>
          {filtered.length === 0 ? (
            <div className="text-sm text-muted-foreground p-4">
              No documents yet for this customer.{" "}
              <Link href={`/sales/create-invoice?customer=${customer.id}`} className="text-primary underline">Create one →</Link>
            </div>
          ) : (
            <Table>
              <THead><TR>
                <TH>Number</TH><TH>Type</TH><TH>Date</TH>
                <TH className="text-right">Total</TH><TH className="text-right">Paid</TH>
                <TH className="text-center">Days</TH>
                <TH>Status</TH><TH />
              </TR></THead>
              <TBody>
                {filtered.map((s) => {
                  const isPO = s.documentType === "Purchase Order";
                  return (
                    <TR 
                      key={s.id} 
                      className="cursor-pointer hover:bg-muted/50 transition-colors group"
                    >
                      <TD className="font-medium" onClick={() => router.push(`/sales/${s.id}`)}>{s.invoiceNumber}</TD>
                      <TD onClick={() => router.push(`/sales/${s.id}`)}><Badge variant="outline">{s.documentType || "Tax Invoice"}</Badge></TD>
                      <TD onClick={() => router.push(`/sales/${s.id}`)}>{formatDate(s.invoiceDate)}</TD>
                      <TD className="text-right font-semibold" onClick={() => router.push(`/sales/${s.id}`)}>{isPO ? "—" : formatINR(s.total)}</TD>
                      <TD className="text-right" onClick={() => router.push(`/sales/${s.id}`)}>{isPO ? "—" : formatINR(s.amountPaid)}</TD>
                      <TD className="text-center text-xs font-mono" onClick={() => router.push(`/sales/${s.id}`)}>
                        {isPO ? "—" : (() => {
                          const days = s.status === "Paid" ? diffDays(s.invoiceDate, s.updatedAt) : diffDays(s.invoiceDate);
                          const color = s.status === "Paid" ? "text-muted-foreground" : days > 30 ? "text-destructive font-bold" : days > 15 ? "text-amber-600 font-semibold" : "text-muted-foreground";
                          return <span className={color}>{days} d</span>;
                        })()}
                      </TD>
                      <TD onClick={() => router.push(`/sales/${s.id}`)}>{isPO ? <span className="text-muted-foreground">—</span> : <StatusBadge status={s.status} />}</TD>
                      <TD className="text-right">
                        <Button size="sm" variant="outline" className="gap-1.5 px-4" title="Print preview; save the PDF where you choose"
                          onClick={(e) => { e.stopPropagation(); setPreview({ src: `/api/sales/${s.id}/pdf`, name: `${s.invoiceNumber || "invoice"}.pdf` }); }}>
                          <FileDown className="h-3.5 w-3.5" />
                          <span>Print / Save PDF</span>
                        </Button>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Payments received ({payments.length})</CardTitle></CardHeader>
        <CardContent>
          {payments.length === 0 ? (
            <div className="text-sm text-muted-foreground p-4">No payments received from this customer yet.</div>
          ) : (
            <Table>
              <THead><TR>
                <TH>Date</TH><TH>Invoice</TH><TH>Method</TH><TH>Notes</TH>
                <TH className="text-right">Amount</TH><TH />
              </TR></THead>
              <TBody>
                {payments.map((p) => (
                  <TR key={p.id}>
                    <TD>{formatDate(p.date)}</TD>
                    <TD>{p.invoiceNumber}</TD>
                    <TD>{p.method}</TD>
                    <TD className="text-muted-foreground">{p.notes}</TD>
                    <TD className="text-right font-semibold">{formatINR(p.amount)}</TD>
                    <TD className="text-right">
                      <Button size="sm" variant="outline" onClick={() => editPayment(p)} className="h-7 text-xs">Edit</Button>
                      <Button size="sm" variant="outline" onClick={() => deletePayment(p.id)} className="text-rose-600 border-rose-200 hover:bg-rose-50 h-7 text-xs">Delete</Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <LumpSumDialog
        open={lumpOpen}
        onClose={() => setLumpOpen(false)}
        title={`Receive lump sum from ${customer.name}`}
        verb="Received"
        bills={lumpBills}
        onSubmit={receiveLump}
      />
      <PdfPreview src={preview?.src} fileName={preview?.name} onClose={() => setPreview(null)} />
    </div>
  );
}

function Stat({ label, value, accent }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className={`text-xl font-semibold mt-1 ${accent || ""}`}>{value}</div>
      </CardContent>
    </Card>
  );
}
function Row({ label, value }) {
  return <div className="flex justify-between"><span className="text-muted-foreground">{label}</span><span>{value}</span></div>;
}
