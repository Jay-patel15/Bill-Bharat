"use client";
import { useEffect, useMemo, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Sparkles, Upload, FileCheck, Loader2, X, RefreshCw, Plus, Trash2,
  CheckCircle2, AlertCircle
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { api, useCompany } from "@/components/company-context";
import { useToast } from "@/components/ui/toast";
import { computeInvoice, gstStateFromGstin, GST_SLABS, isGstCompany } from "@/lib/gst";
import { calcExtractionConfidence, patchItemForAmount } from "@/lib/purchase-ocr";
import { formatINR, localDate } from "@/lib/utils";
import { NoCompanySelected } from "@/components/empty-state";
import { navReplace } from "@/components/back-handler";

const blankItem = () => ({
  name: "", sku: "", hsnCode: "", quantity: 1, unit: "PCS",
  purchasePrice: 0, gstRate: 0, discount: 0, discountMode: "flat", discountValue: 0
});

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function syncLineDiscount(item) {
  const qty = Number(item.quantity) || 0;
  const price = Number(item.purchasePrice) || 0;
  const val = Number(item.discountValue) || 0;
  if (item.discountMode === "percent") {
    return { ...item, discount: Math.max(0, round2((qty * price * val) / 100)) };
  }
  return { ...item, discount: Math.max(0, val) };
}

export default function AiUploadPage() {
  const router = useRouter();
  const toast = useToast();
  const { active } = useCompany();
  const gstOn = isGstCompany(active); // without a GSTIN no GST is claimed on the bill

  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parsed, setParsed] = useState(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [savingFinal, setSavingFinal] = useState(false);

  const [customers, setCustomers] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [productMappings, setProductMappings] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [customerId, setCustomerId] = useState("");

  // Generate / revoke object URL when file changes
  useEffect(() => {
    if (!file) { setPreviewUrl(""); return; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (active?.id) {
      api("/api/customers").then(setCustomers).catch(() => setCustomers([]));
      api("/api/inventory").then(setInventory).catch(() => setInventory([]));
      api("/api/product-mappings").then(setProductMappings).catch(() => setProductMappings([]));
      api("/api/purchases").then(setPurchases).catch(() => setPurchases([]));
    }
  }, [active?.id]);


  async function parsePdf() {
    if (!file) return;
    setParsing(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (active?.id) fd.append("companyId", active.id);
      const res = await fetch("/api/ai/parse-pdf", {
        method: "POST",
        headers: active?.id ? { "x-company-id": active.id } : undefined,
        body: fd
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);

      const d = json.data || {};
      const printedTotal = Number(d.printedTotal) || 0;

      const normalized = {
        supplierName: d.supplierName || "",
        supplierGst: d.supplierGst || "",
        billNumber: d.billNumber || "",
        billDate: d.billDate || localDate(),
        gstMode: d.gstMode === "item" ? "item" : "bill",
        billGstRate: d.billGstRate !== undefined && d.billGstRate !== null ? Number(d.billGstRate) : 0,
        invoiceDiscount: Number(d.invoiceDiscount) || 0,
        extraCharges: Number(d.extraCharges) || 0,
        extraChargesTaxable: Boolean(d.extraChargesTaxable),
        // Exact printed amounts from the bill — editable below, never silently recomputed.
        cgstAmt: Number(d.printedCgst) || 0,
        sgstAmt: Number(d.printedSgst) || 0,
        igstAmt: Number(d.printedIgst) || 0,
        roundOffAmt: Number(d.roundOff) || 0,
        printedCgst: Number(d.printedCgst) || 0,
        printedTotal,
        printedSubtotal: Number(d.printedSubtotal) || 0,
        printedTax: Number(d.printedTax) || 0,
        items: (d.items || []).map((it) => {
          const extractedName = it.name || "";
          // Check if we already have a mapping for this name
          const mapping = productMappings.find(m => m.realName?.toLowerCase() === extractedName.toLowerCase());
          const systemName = mapping?.systemName || extractedName;

          return syncLineDiscount({
            name: systemName,
            realName: extractedName, // Keep original extracted text
            sku: "",
            hsnCode: it.hsnCode || "",
            quantity: Number(it.quantity) || 1,
            unit: it.unit || "PCS",
            purchasePrice: Number(it.purchasePrice) || 0,
            gstRate: it.gstRate !== undefined && it.gstRate !== null && it.gstRate !== "" ? Number(it.gstRate) : 0,
            // Printed/edited amount stays independent of Rate/Qty/Discount edits.
            lineAmount: it.lineAmount !== undefined && it.lineAmount !== null && it.lineAmount !== "" ? Number(it.lineAmount) : undefined,
            discount: Number(it.discount) || 0,
            discountMode: it.discountMode === "percent" ? "percent" : "flat",
            discountValue: Number(it.discountValue ?? it.discount) || 0
          });
        }),
        notes: ""
      };
      setParsed(normalized);
    } catch (e) {
      toast({ type: "error", title: "Parsing failed", message: e.message });
    } finally { setParsing(false); }
  }

  // Compute totals live as the user edits
  const computed = useMemo(() => {
    if (!parsed) return null;
    const isBillGst = parsed.gstMode === "bill";
    const billRate = Number(parsed.billGstRate) || 0;
    const baseItems = (parsed.items || []).map((i) => ({
      ...i,
      sellingPrice: Number(i.purchasePrice) || 0,
      gstRate: !gstOn ? 0 : (isBillGst ? billRate : i.gstRate)
    }));
    const extra = Math.max(0, Number(parsed.extraCharges) || 0);
    const extraTaxable = Boolean(parsed.extraChargesTaxable);
    const extraGstRate = !gstOn || !extraTaxable
      ? 0
      : (isBillGst ? billRate : (billRate || Number(parsed.items?.find((x) => Number(x.gstRate) > 0)?.gstRate) || 0));

    const invItems = (extra > 0 && extraTaxable)
      ? [...baseItems, { name: "Transport / Freight Charges", quantity: 1, sellingPrice: extra, gstRate: extraGstRate, discount: 0 }]
      : baseItems;

    const rawComputed = computeInvoice({
      items: invItems,
      supplierStateCode: gstStateFromGstin(parsed.supplierGst),
      recipientStateCode: active?.stateCode || gstStateFromGstin(active?.gstNumber),
      invoiceDiscount: Number(parsed.invoiceDiscount) || 0,
      // Exact printed (editable) tax + round-off win over per-line recomputation.
      taxOverride: gstOn ? { cgst: parsed.cgstAmt || 0, sgst: parsed.sgstAmt || 0, igst: parsed.igstAmt || 0 } : null,
      roundOffOverride: parsed.roundOffAmt ?? 0
    });

    if (extra > 0 && !extraTaxable) {
      return {
        ...rawComputed,
        items: rawComputed.items,
        itemsSubtotal: rawComputed.subtotal,
        subtotal: round2(rawComputed.subtotal + extra),
        grandTotal: round2(rawComputed.grandTotal + extra),
        extraGstRate: 0
      };
    }

    return {
      ...rawComputed,
      items: rawComputed.items.slice(0, baseItems.length),
      itemsSubtotal: extra > 0 && extraTaxable ? round2(rawComputed.subtotal - extra) : rawComputed.subtotal,
      extraGstRate
    };
  }, [parsed, active?.stateCode, active?.gstNumber, gstOn]);

  const confidence = useMemo(
    () => calcExtractionConfidence(parsed, computed?.grandTotal),
    [parsed, computed?.grandTotal]
  );

  if (!active) return <NoCompanySelected />;

  function setItem(i, patch) {
    setParsed((p) => ({
      ...p,
      items: p.items.map((it, idx) => (idx === i ? syncLineDiscount({ ...it, ...patch }) : it))
    }));
  }
  function addItem() { setParsed((p) => ({ ...p, items: [...p.items, blankItem()] })); }
  function removeItem(i) { setParsed((p) => ({ ...p, items: p.items.filter((_, idx) => idx !== i) })); }

  async function uploadOriginal() {
    if (!file) return "";
    const fd = new FormData();
    fd.append("file", file);
    fd.append("subfolder", "purchases");
    const u = await fetch("/api/upload", { method: "POST", body: fd });
    const uj = await u.json();
    return uj.ok ? uj.data.viewUrl : "";
  }

  async function save({ asDraft }) {
    asDraft ? setSavingDraft(true) : setSavingFinal(true);
    try {
      const pdfUrl = await uploadOriginal();
      const itemsToSave = (parsed.items || []).map((it) => ({
        ...it,
        gstRate: parsed.gstMode === "bill" ? (Number(parsed.billGstRate) || 0) : (Number(it.gstRate) || 0)
      }));
      await api("/api/purchases", {
        method: "POST",
        body: JSON.stringify({
          supplierName: parsed.supplierName,
          supplierGst: parsed.supplierGst,
          billNumber: parsed.billNumber,
          billDate: parsed.billDate,
          items: itemsToSave,
          discount: Number(parsed.invoiceDiscount) || 0,
          extraCharges: Number(parsed.extraCharges) || 0,
          extraChargesTaxable: Boolean(parsed.extraChargesTaxable),
          extraChargesGstRate: computed?.extraGstRate || 0,
          cgstAmt: gstOn ? (Number(parsed.cgstAmt) || 0) : null,
          sgstAmt: gstOn ? (Number(parsed.sgstAmt) || 0) : null,
          igstAmt: gstOn ? (Number(parsed.igstAmt) || 0) : null,
          roundOffAmt: Number(parsed.roundOffAmt) || 0,
          amountPaid: 0,
          notes: parsed.notes || "",
          status: asDraft ? "Pending" : "Unpaid",
          autoCreateInventory: !asDraft,
          pdfUrl,
          customerId
        })
      });
      toast({ type: "success", title: asDraft ? "Saved as draft" : "Approved & inventory updated" });
      navReplace(router, "/purchase");
    } catch (e) {
      toast({ type: "error", title: "Save failed", message: e.message });
    } finally {
      setSavingDraft(false); setSavingFinal(false);
    }
  }

  function reset() { setParsed(null); setFile(null); }

  // ──────────────── Initial upload screen ────────────────
  if (!parsed) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-500" /> AI Purchase Reader
          </h1>
          <p className="text-sm text-muted-foreground">
            Upload a supplier's PDF invoice — AI extracts items, GST and totals so you can review and approve.
          </p>
        </div>

        <Card className="max-w-2xl">
          <CardContent className="p-6 space-y-4">
            <label className="block border-2 border-dashed rounded-lg p-10 text-center cursor-pointer hover:bg-accent transition-colors">
              <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
              <Upload className="h-8 w-8 mx-auto text-muted-foreground" />
              <div className="mt-3 font-medium">{file ? file.name : "Click to choose a PDF or photo"}</div>
              <div className="text-xs text-muted-foreground mt-1">
                {file ? `${Math.round(file.size / 1024)} KB` : "PDF, JPG, or PNG bills up to 10 MB"}
              </div>
            </label>
            <Button disabled={!file || parsing} onClick={parsePdf} className="w-full">
              {parsing
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Parsing with Gemini…</>
                : <><Sparkles className="h-4 w-4" /> Extract with AI</>}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ──────────────── Review screen — PDF preview + extracted data ────────────────
  const interstate = computed?.interstate;
  const totalTax = (computed?.cgst || 0) + (computed?.sgst || 0) + (computed?.igst || 0);
  const high = confidence >= 85;
  const med = confidence >= 60;
  
  const isDuplicate = parsed && parsed.billNumber && purchases.some(p => p.billNumber === parsed.billNumber && (p.supplierName === parsed.supplierName || p.supplierGst === parsed.supplierGst));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-amber-500" /> AI Purchase Reader
        </h1>
        <Button variant="outline" size="sm" onClick={reset}>
          <X className="h-3.5 w-3.5" /> Upload another
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ───── LEFT: PDF preview ───── */}
        <Card className="overflow-hidden">
          <div className="p-4 border-b">
            <h2 className="font-semibold">Purchase PDF Analysis</h2>
            <p className="text-xs text-muted-foreground mt-1">
              Uploaded vendor invoice. AI extracted line items and tax details on the right.
            </p>
          </div>
          <div className="p-4 bg-slate-100 flex items-center gap-2 text-xs">
            <FileCheck className="h-4 w-4 text-emerald-600" />
            <span className="truncate flex-1">{file?.name}</span>
            <span className="text-muted-foreground">{Math.round((file?.size || 0) / 1024)} KB</span>
          </div>
          <div className="bg-slate-200 overflow-auto" style={{ height: 720 }}>
            {previewUrl ? (
              file?.type?.startsWith("image/")
                ? <img src={previewUrl} alt="Bill preview" className="w-full h-auto object-contain" />
                : <iframe src={previewUrl} className="w-full h-full" title="PDF preview" />
            ) : (
              <div className="h-full grid place-items-center text-sm text-muted-foreground">No preview available</div>
            )}
          </div>
        </Card>

        {/* ───── RIGHT: extracted data, editable ───── */}
        <Card className="overflow-hidden">
          <div className="p-4 border-b flex items-center justify-between">
            <div>
              <h2 className="font-semibold">AI Extraction Result</h2>
              <div className={`mt-1 text-xs flex items-center gap-1.5 ${high ? "text-emerald-600" : med ? "text-amber-600" : "text-rose-600"}`}>
                {high ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
                {high ? "High Confidence Match" : med ? "Medium Confidence — Review Total" : "Low Confidence — Review Bill"} {confidence}%
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={parsePdf} disabled={parsing} title="Re-extract">
              <RefreshCw className={`h-3.5 w-3.5 ${parsing ? "animate-spin" : ""}`} />
            </Button>
          </div>

          <div className="p-4 space-y-4 max-h-[75vh] overflow-auto">
            {isDuplicate && (
              <div className="bg-red-50 text-red-700 p-3 rounded-md border border-red-200 text-sm flex items-start gap-2 shadow-sm">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <div>
                  <strong>Warning! Duplicate Bill Detected.</strong>
                  <p>A bill with number <b>{parsed.billNumber}</b> from this supplier already exists in your purchases.</p>
                </div>
              </div>
            )}

            {/* Top fields */}
            <div className="mb-4">
              <Field label="BILLED TO (CUSTOMER)">
                <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">-- None (Company Expense) --</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </Select>
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field label="VENDOR NAME">
                <Input value={parsed.supplierName} onChange={(e) => setParsed({ ...parsed, supplierName: e.target.value })} />
              </Field>
              <Field label="INVOICE DATE">
                <Input type="date" value={parsed.billDate} onChange={(e) => setParsed({ ...parsed, billDate: e.target.value })} />
              </Field>
              <Field label="VENDOR GSTIN">
                <Input value={parsed.supplierGst} onChange={(e) => setParsed({ ...parsed, supplierGst: e.target.value.toUpperCase() })} />
              </Field>
              <Field label="BILL NUMBER">
                <Input value={parsed.billNumber} onChange={(e) => setParsed({ ...parsed, billNumber: e.target.value })} />
              </Field>
            </div>

            {/* Items list */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                  EXTRACTED ITEMS ({parsed.items.length})
                </div>
                <div className="flex items-center gap-2">
                  {gstOn && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (parsed.gstMode === "bill") {
                          const r = Number(parsed.billGstRate) || 0;
                          setParsed((p) => ({
                            ...p,
                            gstMode: "item",
                            items: p.items.map((it) => ({ ...it, gstRate: r }))
                          }));
                        } else {
                          const firstRate = Number(parsed.items.find((it) => Number(it.gstRate) > 0)?.gstRate) || 0;
                          setParsed((p) => ({
                            ...p,
                            gstMode: "bill",
                            billGstRate: p.billGstRate || firstRate
                          }));
                        }
                      }}
                    >
                      {parsed.gstMode === "bill" ? "Switch to per-item GST" : "Apply GST after subtotal"}
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={addItem}>
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                {parsed.items.map((it, i) => (
                  <ItemCard
                    key={i}
                    item={it}
                    computed={computed?.items[i]}
                    gstOn={gstOn}
                    showItemGst={gstOn && parsed.gstMode === "item"}
                    inventory={inventory}
                    onChange={(patch) => setItem(i, patch)}
                    onRemove={() => removeItem(i)}
                  />
                ))}
                {parsed.items.length === 0 && (
                  <div className="text-sm text-muted-foreground text-center p-6 border border-dashed rounded">
                    No items extracted. Add manually using the button above.
                  </div>
                )}
              </div>
            </div>

            {/* Totals */}
            {!gstOn && (Number(parsed.printedTax) > 0 || Number(parsed.billGstRate) > 0) && (
              <div className="bg-amber-50 text-amber-800 p-3 rounded-md border border-amber-200 text-xs flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <div>
                  <b>GST is set to 0%</b> because active company <b>{active.name}</b> has no GSTIN in Settings → Company details (supplier bill shows {formatINR(parsed.printedTax)} tax). Add your company GSTIN in Settings if this is a GST-registered company.
                </div>
              </div>
            )}
            <div className="rounded-md border bg-muted/30 p-3 space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-2 pb-1">
                <label className="text-xs text-muted-foreground whitespace-nowrap">Bill-level Discount (₹)</label>
                <Input
                  type="number"
                  min={0}
                  step="any"
                  className="h-8 w-32 text-right"
                  value={parsed.invoiceDiscount ?? 0}
                  onChange={(e) => setParsed({ ...parsed, invoiceDiscount: Number(e.target.value) })}
                />
              </div>
              <Row label="Items Subtotal" value={formatINR(computed?.itemsSubtotal ?? computed?.subtotal ?? 0)} />
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-muted-foreground whitespace-nowrap">Transport / Freight Charges (₹)</label>
                <Input
                  type="number"
                  min={0}
                  step="any"
                  className="h-8 w-32 text-right"
                  value={parsed.extraCharges ?? 0}
                  onChange={(e) => setParsed({ ...parsed, extraCharges: Number(e.target.value) })}
                />
              </div>
              {gstOn && Number(parsed.extraCharges) > 0 && (
                <label className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-primary"
                    checked={Boolean(parsed.extraChargesTaxable)}
                    onChange={(e) => setParsed({ ...parsed, extraChargesTaxable: e.target.checked })}
                  />
                  Include transport/freight in GST
                </label>
              )}
              {gstOn && parsed.gstMode === "bill" && (
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs text-muted-foreground whitespace-nowrap">GST % (after subtotal)</label>
                  <Select
                    className="h-8 w-28"
                    value={parsed.billGstRate ?? 0}
                    onChange={(e) => {
                      const rate = Number(e.target.value) || 0;
                      const base = computed?.itemsSubtotal ?? computed?.subtotal ?? 0;
                      const half = round2((base * rate) / 200);
                      setParsed({
                        ...parsed, billGstRate: rate,
                        cgstAmt: interstate ? 0 : half, sgstAmt: interstate ? 0 : half,
                        igstAmt: interstate ? round2((base * rate) / 100) : 0
                      });
                    }}
                  >
                    {[...new Set([...GST_SLABS, Number(parsed.billGstRate || 0)])].sort((a, b) => a - b).map((r) => (
                      <option key={r} value={r}>{r}%</option>
                    ))}
                  </Select>
                </div>
              )}
              {gstOn && (interstate
                ? <TaxAmtRow label="IGST (₹)" value={parsed.igstAmt} onChange={(v) => setParsed({ ...parsed, igstAmt: v })} />
                : (<>
                    <TaxAmtRow label="CGST (₹)" value={parsed.cgstAmt} onChange={(v) => setParsed({ ...parsed, cgstAmt: v })} />
                    <TaxAmtRow label="SGST (₹)" value={parsed.sgstAmt} onChange={(v) => setParsed({ ...parsed, sgstAmt: v })} />
                  </>))}
              {gstOn && <div className="text-[11px] text-muted-foreground">Exact printed tax from the bill — edit if you change items, rates or discount.</div>}
              {gstOn && <Row label="Total Tax (GST)" value={formatINR(totalTax)} />}
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-muted-foreground whitespace-nowrap">Round Off (₹)</label>
                <Input
                  type="number" step="any"
                  className="h-8 w-32 text-right"
                  value={parsed.roundOffAmt ?? 0}
                  onChange={(e) => setParsed({ ...parsed, roundOffAmt: Number(e.target.value) })}
                />
              </div>
              <div className="border-t pt-2 mt-2 flex items-baseline justify-between">
                <span className="font-semibold">Total Amount</span>
                <span className="text-2xl font-bold">{formatINR(computed?.grandTotal || 0)}</span>
              </div>
              {parsed.printedTotal > 0 && (
                Math.abs((computed?.grandTotal || 0) - parsed.printedTotal) <= 1 ? (
                  <div className="text-xs text-emerald-700 flex items-center gap-1.5 pt-1">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    Matches printed bill total ({formatINR(parsed.printedTotal)})
                  </div>
                ) : (
                  <div className="text-xs text-amber-700 flex items-center gap-1.5 pt-1">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    Printed bill total is {formatINR(parsed.printedTotal)} (difference {formatINR(Math.abs((computed?.grandTotal || 0) - parsed.printedTotal))}) — review Qty, Rate, Disc, Transport, or GST%.
                  </div>
                )
              )}
            </div>

            <Field label="Notes">
              <Textarea rows={2} value={parsed.notes || ""} onChange={(e) => setParsed({ ...parsed, notes: e.target.value })} />
            </Field>
          </div>

          {/* Action bar */}
          <div className="border-t p-3 flex justify-end gap-2 bg-background">
            <Button variant="outline" onClick={() => save({ asDraft: true })} disabled={savingDraft || savingFinal}>
              {savingDraft ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save Draft"}
            </Button>
            <Button onClick={() => save({ asDraft: false })} disabled={savingDraft || savingFinal || !parsed.supplierName || parsed.items.length === 0}>
              {savingFinal ? <><Loader2 className="h-4 w-4 animate-spin" /> Approving…</> : "Approve & Add to Inventory"}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}

function ItemCard({ item, computed, gstOn, showItemGst, inventory, onChange, onRemove }) {
  // Explicit printed/typed amount wins; fallback only for manually added rows.
  const lineAmount = item.lineAmount !== undefined && item.lineAmount !== null && item.lineAmount !== ""
    ? Number(item.lineAmount) || 0
    : round2(Math.max(0, (Number(item.quantity) || 0) * (Number(item.purchasePrice) || 0) - (Number(item.discount) || 0)));
  return (
    <div className="rounded-md border-2 border-slate-300 p-3 space-y-2 bg-background shadow-sm">
      <div className="flex flex-col gap-2 mb-2 border-b pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1">
             <div className="text-[10px] text-amber-600 font-bold uppercase mb-1 flex items-center gap-1">
                <Sparkles className="h-3 w-3" /> Extracted: {item.realName}
             </div>
             <Input
                className="font-medium h-9"
                value={item.name}
                onChange={(e) => onChange({ name: e.target.value })}
                placeholder="System product name"
              />
          </div>
          <Button variant="ghost" size="icon" className="mt-5" onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-foreground uppercase font-semibold whitespace-nowrap">Link To Master Product:</span>
          <SearchableSelect 
            options={(inventory || []).map(inv => ({ value: inv.name, label: inv.name }))}
            value={inventory?.some(inv => inv.name === item.name) ? item.name : ""}
            onChange={(val) => {
              if (val) onChange({ name: val });
            }}
            placeholder={item.name || "-- Search Inventory --"}
          />
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <LabeledMini label="SKU">
          <Input value={item.sku} onChange={(e) => onChange({ sku: e.target.value })} />
        </LabeledMini>
        <LabeledMini label="HSN">
          <Input value={item.hsnCode} onChange={(e) => onChange({ hsnCode: e.target.value })} />
        </LabeledMini>
        <LabeledMini label="Qty">
          <Input type="number" min={0} step="0.01" value={item.quantity} onChange={(e) => onChange({ quantity: Number(e.target.value) })} />
        </LabeledMini>
        <LabeledMini label="Unit">
          <Input value={item.unit} onChange={(e) => onChange({ unit: e.target.value })} />
        </LabeledMini>
        <LabeledMini label="Rate">
          <Input type="number" min={0} step="any" value={item.purchasePrice} onChange={(e) => onChange({ purchasePrice: Number(e.target.value) })} />
        </LabeledMini>
        {showItemGst && (
          <LabeledMini label="GST%">
            <Select value={item.gstRate} onChange={(e) => onChange({ gstRate: Number(e.target.value) })}>
              {[...new Set([...GST_SLABS, Number(item.gstRate || 0)])].sort((a, b) => a - b).map((r) => (
                <option key={r} value={r}>{r}%</option>
              ))}
            </Select>
          </LabeledMini>
        )}
        <LabeledMini
          className={!showItemGst ? "col-span-2" : ""}
          label={item.discountMode === "percent" ? `Disc% (−${formatINR(item.discount || 0)})` : "Disc (₹)"}
        >
          <div className="flex gap-1">
            <Input
              type="number"
              min={0}
              step="any"
              value={item.discountValue ?? item.discount}
              onChange={(e) => onChange({ discountValue: Number(e.target.value) })}
            />
            <Select
              className="w-16 px-1.5"
              aria-label="Discount type"
              value={item.discountMode || "flat"}
              onChange={(e) => {
                const mode = e.target.value;
                const qty = Number(item.quantity) || 0;
                const price = Number(item.purchasePrice) || 0;
                const gross = qty * price;
                if (mode === "percent") {
                  const pct = gross > 0 ? round2(((Number(item.discount) || 0) / gross) * 100) : 0;
                  onChange({ discountMode: "percent", discountValue: pct });
                } else {
                  onChange({ discountMode: "flat", discountValue: Number(item.discount) || 0 });
                }
              }}
            >
              <option value="flat">₹</option>
              <option value="percent">%</option>
            </Select>
          </div>
        </LabeledMini>
        <LabeledMini label="Amount (₹)">
          <Input
            type="number"
            min={0}
            step="any"
            className="text-right font-semibold"
            value={lineAmount}
            onChange={(e) => onChange(patchItemForAmount(item, e.target.value))}
          />
          {showItemGst && Number(item.gstRate) > 0 && (
            <div className="text-[10px] text-muted-foreground text-right mt-0.5">incl. {item.gstRate}% GST: {formatINR(computed?.total || 0)}</div>
          )}
        </LabeledMini>
      </div>
    </div>
  );
}

function LabeledMini({ label, className = "", children }) {
  return (
    <label className={`block ${className}`}>
      <span className="text-[10px] text-muted-foreground tracking-wide">{label}</span>
      {children}
    </label>
  );
}

function Row({ label, value }) {
  return <div className="flex justify-between"><span className="text-muted-foreground">{label}</span><span>{value}</span></div>;
}

function TaxAmtRow({ label, value, onChange }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <label className="text-xs text-muted-foreground whitespace-nowrap">{label}</label>
      <Input type="number" min={0} step="any" className="h-8 w-32 text-right" value={value ?? 0} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

function SearchableSelect({ options, value, onChange, placeholder }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const displayValue = options.find(o => o.value === value)?.label || "";

  return (
    <div className="relative flex-1" ref={ref}>
      <div 
        className="flex h-8 w-full items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-xs ring-offset-background cursor-pointer hover:bg-muted/30"
        onClick={() => setOpen(!open)}
      >
        <span className={displayValue ? "" : "text-muted-foreground"}>{displayValue || placeholder}</span>
      </div>
      {open && (
        <div className="absolute top-full left-0 mt-1 w-full z-50 bg-background border rounded-md shadow-md max-h-56 flex flex-col overflow-hidden">
          <div className="p-1 border-b bg-muted/20">
            <input 
              autoFocus
              className="h-8 w-full text-xs px-2 bg-transparent outline-none" 
              placeholder="Type to search..." 
              value={search} 
              onChange={e => setSearch(e.target.value)} 
            />
          </div>
          <div className="overflow-y-auto p-1 bg-background">
            {options.filter(o => o.label.toLowerCase().includes(search.toLowerCase())).map(o => (
              <div 
                key={o.value} 
                className={`px-2 py-1.5 text-xs hover:bg-accent hover:text-accent-foreground cursor-pointer rounded-sm ${o.value === value ? "bg-accent/50 font-medium" : ""}`}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                  setSearch("");
                }}
              >
                {o.label}
              </div>
            ))}
            {options.filter(o => o.label.toLowerCase().includes(search.toLowerCase())).length === 0 && (
              <div className="px-2 py-3 text-xs text-muted-foreground text-center">No matches found</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
