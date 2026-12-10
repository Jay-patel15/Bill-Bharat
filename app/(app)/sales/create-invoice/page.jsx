"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Trash2, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { api, useCompany } from "@/components/company-context";
import { useToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { computeInvoice, gstStateFromGstin, GST_SLABS, GST_UNITS, isGstCompany } from "@/lib/gst";
import { formatINR, nextInvoiceNumber, DEFAULT_NUMBER_FORMAT, DOCUMENT_TYPES, getDocumentType, formatInvoiceNotes, parseInvoiceNotes, STATES, localDate } from "@/lib/utils";
import { NoCompanySelected } from "@/components/empty-state";
import { ItemSearch } from "@/components/item-search";
import { MASTER_CREATED, OPEN_QUICK_CREATE } from "@/components/quick-create";
import { navReplace } from "@/components/back-handler";
import { PdfPreview } from "@/components/pdf-preview";

const blankItem = () => ({
  inventoryId: "", name: "", description: "", hsnCode: "", quantity: 1,
  sellingPrice: 0, gstRate: 18, discount: 0, unit: "PCS", included: true
});

const blankTransport = {
  challanNumber: "", challanDate: "", orderNumber: "", orderDate: "", lrNumber: "", lrDate: "",
  transporter: "", ewayNumber: "", paymentTerms: "", validTill: "", consigneeSameAsBuyer: true, consigneeName: "",
  consigneeAddress: "", consigneeGst: "", consigneePhone: "", consigneeState: "", consigneeStateCode: "",
  sourceSaleId: "", sourceDocNumber: "", sourceDocType: "", sourceDocDate: "", skipStock: false
};

/** Allocates previously dispatched Delivery Challan quantities against source lines (FIFO by item key). */
function computePreviouslyDelivered(sourceId, sourceItems, salesList) {
  const dcs = (salesList || []).filter((s) => {
    if (s.documentType !== "Delivery Challan") return false;
    const { metadata } = parseInvoiceNotes(s.notes || "");
    return metadata?.sourceSaleId === sourceId;
  });
  const pool = new Map();
  for (const dc of dcs) {
    for (const it of (dc.items || [])) {
      const key = it.inventoryId || String(it.name || "").trim().toLowerCase();
      if (!key) continue;
      pool.set(key, (pool.get(key) || 0) + (Number(it.quantity) || 0));
    }
  }
  return (sourceItems || []).map((it) => {
    const key = it.inventoryId || String(it.name || "").trim().toLowerCase();
    const ordered = Number(it.quantity) || 0;
    const avail = pool.get(key) || 0;
    const prev = Math.min(ordered, avail);
    pool.set(key, avail - prev);
    return { sourceQty: ordered, prevDelivered: prev, remainingQty: Math.max(0, ordered - prev) };
  });
}

const NEW_CUSTOMER = "__new_customer__"; // dropdown option that opens the customer form
const NEW_SUPPLIER = "__new_supplier__"; // dropdown option that opens the supplier form

export default function CreateInvoicePage() {
  const router = useRouter();
  const search = useSearchParams();
  const toast = useToast();
  const { active } = useCompany();
  const gstOn = isGstCompany(active); // no GSTIN on the company: bill without GST
  const [showCost, setShowCost] = useState(false); // on-screen only: purchase rate and margin, never printed
  // ?edit=<saleId> opens an existing document: same form, saved with PUT. Number and customer stay fixed.
  const editId = search.get("edit") || "";
  // ?convertFrom=<quotationId> starts a Tax Invoice from that quotation.
  const convertFrom = search.get("convertFrom") || "";
  // ?challanFrom=<saleId> starts an editable Delivery Challan from a Tax Invoice, Proforma Invoice, or Purchase Order.
  const challanFrom = search.get("challanFrom") || "";

  const [docType, setDocType] = useState(search.get("type") || "Tax Invoice");
  const docTypeRef = useRef(docType);
  docTypeRef.current = docType;
  const [customers, setCustomers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [allSales, setAllSales] = useState([]);
  const [customerId, setCustomerId] = useState(search.get("customer") || "");
  const [supplierId, setSupplierId] = useState(search.get("supplier") || "");
  const [fallbackSupplier, setFallbackSupplier] = useState(null);
  const [supplierLocked, setSupplierLocked] = useState(true);
  const [loadingEdit, setLoadingEdit] = useState(Boolean(editId));
  const [shipToCustomerId, setShipToCustomerId] = useState("");
  const [sourceSaleId, setSourceSaleId] = useState(challanFrom || "");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [items, setItems] = useState([blankItem()]);
  const [invoiceDate, setInvoiceDate] = useState(localDate());
  const [dueDate, setDueDate] = useState("");
  const [discount, setDiscount] = useState(0);
  const [amountPaid, setAmountPaid] = useState(0);
  const [excessOk, setExcessOk] = useState(false); // user chose to keep an amount above the total
  const paidInput = useRef(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [consumableLine, setConsumableLine] = useState(null); // item index whose consumables popup is open
  const [draft, setDraft] = useState([]);
  const [numberDirty, setNumberDirty] = useState(false);
  const [numberFormat, setNumberFormat] = useState(DEFAULT_NUMBER_FORMAT);
  const [showTransport, setShowTransport] = useState(false);
  const [transport, setTransport] = useState(blankTransport);
  const [previewing, setPreviewing] = useState(false);
  const [pdfPreview, setPdfPreview] = useState(null); // { src, name } of the draft's PDF while open
  const [askItem, setAskItem] = useState(null); // typed item not in stock: { name, hsnCode, unit, sellingPrice, gstRate }
  const declinedItems = useRef(new Set()); // names the user answered "No" to, so we do not ask again

  useEffect(() => {
    if (!active?.id) return;
    api("/api/customers").then(setCustomers).catch(() => setCustomers([]));
    api("/api/suppliers").then(setSuppliers).catch(() => setSuppliers([]));
    api("/api/inventory").then(setInventory).catch(() => setInventory([]));
    api("/api/sales").then(setAllSales).catch(() => setAllSales([]));
    api("/api/settings/invoice-template").then((r) => setNumberFormat(r.template.text.numberFormat)).catch(() => {});
  }, [active?.id]);

  // Keep a direct fallback supplier record whenever supplierId is set (e.g. ?supplier=<id> or ?edit=<id> before the list finishes loading).
  useEffect(() => {
    if (!active?.id || !supplierId) return;
    if (suppliers.some((x) => x.id === supplierId) || fallbackSupplier?.id === supplierId) return;
    api(`/api/suppliers/${supplierId}`).then(setFallbackSupplier).catch(() => {});
  }, [active?.id, supplierId, suppliers, fallbackSupplier?.id]);

  // Edit mode: fill the form from the saved document. Its notes hold the transport details as metadata.
  useEffect(() => {
    if (!editId || !active?.id) return;
    let alive = true;
    setLoadingEdit(true);
    api(`/api/sales/${editId}`).then(async (s) => {
      if (!alive) return;
      if (getDocumentType(s.documentType).affectsOutstanding && Number(s.amountPaid) > 0) {
        throw new Error("This invoice has payments. Only unpaid invoices can be edited");
      }
      const { notes: plain, metadata } = parseInvoiceNotes(s.notes || "");
      const docTypeVal = s.documentType || "Tax Invoice";
      let resolvedSupplierId = s.supplierId || "";
      let resolvedCustomerId = s.customerId || "";
      let lockSupplier = Boolean(resolvedSupplierId);

      if (resolvedSupplierId) {
        api(`/api/suppliers/${resolvedSupplierId}`).then((sup) => { if (alive && sup) setFallbackSupplier(sup); }).catch(() => {});
      } else if (docTypeVal === "Purchase Order" && resolvedCustomerId) {
        // Legacy PO created against a customer: auto-match a supplier with the same name or allow picking one.
        try {
          const [cust, supList] = await Promise.all([
            api(`/api/customers/${resolvedCustomerId}`).catch(() => null),
            api("/api/suppliers").catch(() => [])
          ]);
          if (cust) {
            const match = (supList || []).find((x) => String(x.name || "").trim().toLowerCase() === String(cust.name || "").trim().toLowerCase());
            if (match) {
              resolvedSupplierId = match.id;
              resolvedCustomerId = "";
              setFallbackSupplier(match);
              lockSupplier = false;
            }
          }
        } catch {}
      }

      if (!alive) return;
      setDocType(docTypeVal);
      setCustomerId(resolvedCustomerId);
      setSupplierId(resolvedSupplierId);
      setSupplierLocked(docTypeVal === "Purchase Order" ? lockSupplier : true);
      setShipToCustomerId("");
      setNumberDirty(true);
      setInvoiceNumber(s.invoiceNumber || "");
      setInvoiceDate(s.invoiceDate || localDate());
      setDueDate(s.dueDate || "");
      setItems(s.items?.length ? s.items.map((it) => ({ ...it, included: true })) : [blankItem()]);
      setDiscount(Number(s.discount) || 0);
      setNotes(plain);
      setTransport({ ...blankTransport, ...metadata });
      setSourceSaleId(metadata?.sourceSaleId || "");
      setLoadingEdit(false);
    }).catch((e) => {
      if (!alive) return;
      setLoadingEdit(false);
      toast({ type: "error", title: "Could not open invoice", message: e.message });
      navReplace(router, "/sales");
    });
    return () => { alive = false; };
  }, [editId, active?.id]);

  /** Loads an Invoice, Proforma Invoice, or Purchase Order into an editable partial Delivery Challan. */
  async function loadChallanSource(srcId) {
    if (!srcId || !active?.id) return;
    try {
      const [src, salesList] = await Promise.all([
        api(`/api/sales/${srcId}`),
        allSales.length ? Promise.resolve(allSales) : api("/api/sales").catch(() => [])
      ]);
      const allowed = !src.documentType || src.documentType === "Tax Invoice" || src.documentType === "Proforma Invoice" || src.documentType === "Purchase Order";
      if (!allowed) throw new Error("Delivery Challan can only be made from a Tax Invoice, Proforma Invoice, or Purchase Order");
      const { notes: plain, metadata } = parseInvoiceNotes(src.notes || "");
      const fromPO = src.documentType === "Purchase Order" || (src.supplierId && !src.customerId);
      setDocType("Delivery Challan");
      setSourceSaleId(src.id);
      if (fromPO) {
        setSupplierId(src.supplierId || "");
        setCustomerId("");
      } else {
        setCustomerId(src.customerId || "");
        setSupplierId("");
      }
      setShipToCustomerId("");
      const progress = computePreviouslyDelivered(src.id, src.items || [], salesList);
      const anyRemaining = progress.some((p) => p.remainingQty > 0);
      const mapped = (src.items || []).map((it, idx) => {
        const p = progress[idx];
        const qty = anyRemaining ? (p.remainingQty > 0 ? p.remainingQty : 0) : p.sourceQty;
        return {
          inventoryId: it.inventoryId || "",
          name: it.name || "",
          description: it.description || "",
          hsnCode: it.hsnCode || "",
          unit: it.unit || "PCS",
          sellingPrice: 0,
          gstRate: 0,
          discount: 0,
          quantity: qty,
          included: anyRemaining ? p.remainingQty > 0 : true,
          sourceQty: p.sourceQty,
          prevDelivered: p.prevDelivered,
          remainingQty: p.remainingQty,
          consumablesUsed: []
        };
      });
      setItems(mapped.length ? mapped : [blankItem()]);
      setDiscount(0);
      setNotes(plain);
      setTransport({
        ...blankTransport,
        ...metadata,
        consigneeSameAsBuyer: fromPO ? false : (metadata?.consigneeSameAsBuyer !== false),
        sourceSaleId: src.id,
        sourceDocNumber: src.invoiceNumber || "",
        sourceDocType: src.documentType || "Tax Invoice",
        sourceDocDate: src.invoiceDate || "",
        skipStock: (src.documentType || "Tax Invoice") === "Tax Invoice" || src.documentType === "Purchase Order",
        orderNumber: metadata?.orderNumber || src.invoiceNumber || "",
        orderDate: metadata?.orderDate || src.invoiceDate || ""
      });
    } catch (e) {
      toast({ type: "error", title: "Could not load source document", message: e.message });
    }
  }

  function clearChallanSource() {
    setSourceSaleId("");
    setTransport((t) => ({
      ...t,
      sourceSaleId: "",
      sourceDocNumber: "",
      sourceDocType: "",
      sourceDocDate: "",
      skipStock: false
    }));
    setItems((arr) => arr.map(({ sourceQty, prevDelivered, remainingQty, ...rest }) => rest));
  }

  useEffect(() => {
    if (!challanFrom || editId || !active?.id) return;
    loadChallanSource(challanFrom);
  }, [challanFrom, editId, active?.id]);

  // Convert a quotation: fill this new Tax Invoice from it. The number and date are new.
  useEffect(() => {
    if (!convertFrom || !active?.id) return;
    api(`/api/sales/${convertFrom}`).then((q) => {
      if (q.documentType !== "Quotation" || q.status === "Converted") throw new Error("This quotation cannot be converted");
      const { notes: plain, metadata } = parseInvoiceNotes(q.notes || "");
      setDocType("Tax Invoice");
      setCustomerId(q.customerId || "");
      setSupplierId("");
      setShipToCustomerId("");
      setItems(q.items?.length ? q.items : [blankItem()]);
      setDiscount(Number(q.discount) || 0);
      setNotes(plain);
      setTransport({ ...blankTransport, ...metadata });
    }).catch((e) => {
      toast({ type: "error", title: "Could not convert", message: e.message });
      navReplace(router, "/sales");
    });
  }, [convertFrom, active?.id]);

  // Alt+C quick create: add the new customer/supplier/item to the lists (and select a new party).
  useEffect(() => {
    const added = (e) => {
      const { kind, record } = e.detail;
      if (kind === "customer") {
        setCustomers((l) => [...l, record]);
        if (docTypeRef.current === "Purchase Order") {
          const stateCode = record.stateCode || gstStateFromGstin(record.gstNumber || "") || "";
          const stateName = record.state || (STATES.find(([c]) => c === stateCode)?.[1] || "");
          setShipToCustomerId(record.id);
          setTransport((t) => ({
            ...t,
            consigneeSameAsBuyer: false,
            consigneeName: record.name || "",
            consigneeAddress: record.address || "",
            consigneePhone: record.phone || "",
            consigneeGst: record.gstNumber || "",
            consigneeStateCode: stateCode,
            consigneeState: stateName
          }));
        } else {
          setCustomerId(record.id);
        }
      } else if (kind === "supplier") {
        setSuppliers((l) => [...l, record]);
        if (docTypeRef.current === "Purchase Order") setSupplierId(record.id);
      } else {
        setInventory((l) => [...l, record]);
        // Link the invoice row that asked for this item, so its stock is tracked.
        setItems((arr) => arr.map((it) => !it.inventoryId && it.name?.trim().toLowerCase() === record.name?.trim().toLowerCase()
          ? { ...it, inventoryId: record.id, name: record.name, description: it.description || record.description || "", hsnCode: record.hsnCode || "", sellingPrice: Number(record.sellingPrice) || 0, gstRate: Number(record.gstRate) || 0, unit: record.unit || "PCS", consumablesUsed: [] }
          : it));
      }
    };
    window.addEventListener(MASTER_CREATED, added);
    return () => window.removeEventListener(MASTER_CREATED, added);
  }, []);

  // Auto-suggest the next number whenever doc type or sales list changes
  // (but don't overwrite if the user has edited it).
  useEffect(() => {
    if (numberDirty) return;
    const dt = getDocumentType(docType);
    setInvoiceNumber(nextInvoiceNumber(allSales.map((s) => s.invoiceNumber), dt.prefix, numberFormat, invoiceDate));
  }, [docType, allSales, numberDirty, numberFormat, invoiceDate]);

  const dt = getDocumentType(docType);
  const isPO = dt.value === "Purchase Order";
  const isDC = dt.value === "Delivery Challan";
  const noRates = dt.hasRates === false;
  const isSupplierParty = isPO || (isDC && Boolean(supplierId && !customerId));
  // allSales is newest first, so the first match is the last number issued for this document type.
  const previousNumber = allSales.find((s) => (s.documentType || "Tax Invoice") === docType)?.invoiceNumber || "";
  const customer = customers.find((c) => c.id === customerId);
  const supplier = suppliers.find((s) => s.id === supplierId) || (fallbackSupplier?.id === supplierId ? fallbackSupplier : null);
  const party = isSupplierParty ? supplier : customer;
  const supplierStateCode = active?.stateCode || gstStateFromGstin(active?.gstNumber || "");
  const recipientStateCode = party?.stateCode || gstStateFromGstin(party?.gstNumber || "") || supplierStateCode;

  const computed = useMemo(() => {
    // Same rule as the server: without a GSTIN every line is priced at 0% GST; POs and Delivery Challans carry no rates.
    // On Delivery Challans, excluded or zero-qty lines count as 0 in totals while keeping row indices aligned.
    const normalized = isDC
      ? items.map((it) => (it.included === false || !(Number(it.quantity) > 0) ? { ...it, quantity: 0 } : it))
      : items;
    const priced = noRates
      ? normalized.map((it) => ({ ...it, sellingPrice: 0, discount: 0, gstRate: 0 }))
      : (gstOn && dt.taxable ? normalized : normalized.map((it) => ({ ...it, gstRate: 0 })));
    const c = computeInvoice({ items: priced, supplierStateCode, recipientStateCode, invoiceDiscount: noRates ? 0 : (Number(discount) || 0), roundToRupee: dt.taxable });
    if (!dt.taxable) {
      for (const it of c.items) { it.cgst = it.sgst = it.igst = 0; it.total = it.taxable; }
      c.cgst = c.sgst = c.igst = 0;
      c.grandTotal = c.subtotal;
    }
    return c;
  }, [items, supplierStateCode, recipientStateCode, discount, dt.taxable, gstOn, noRates, isDC]);

  const overPaid = dt.affectsOutstanding && !editId && Number(amountPaid) > computed.grandTotal + 0.001 && !excessOk;

  // Typing or picking a name in the last row also opens a blank row under it (auto add row).
  function setItem(i, patch) {
    setItems((arr) => {
      const next = arr.map((it, idx) => idx === i ? { ...it, ...patch } : it);
      return i === arr.length - 1 && patch.name?.trim() ? [...next, blankItem()] : next;
    });
  }
  function insertRow(at) { setItems((arr) => [...arr.slice(0, at), blankItem(), ...arr.slice(at)]); }
  function pickInventory(i, inv) {
    setItem(i, {
      inventoryId: inv.id,
      name: inv.name,
      description: inv.description || "",
      hsnCode: inv.hsnCode || "",
      sellingPrice: noRates ? 0 : (Number(inv.sellingPrice) || 0),
      gstRate: Number(inv.gstRate) || 0,
      unit: inv.unit || "PCS",
      consumablesUsed: []
    });
    if (Number(inv.consumables) && docType === "Tax Invoice") openConsumables(i, []);
  }

  // Typed item name that is not in inventory (and not already declined): ask whether to add it.
  function checkNewItem(i) {
    const it = items[i];
    const name = it?.name?.trim();
    if (!name || it.inventoryId || declinedItems.current.has(name.toLowerCase())) return;
    const key = name.toLowerCase();
    if (inventory.some((x) => [x.name, x.sku, x.barcode].some((v) => v?.trim().toLowerCase() === key))) return;
    setAskItem({ name, description: it.description || "", hsnCode: it.hsnCode || "", unit: it.unit || "PCS", sellingPrice: it.sellingPrice || "", gstRate: it.gstRate ?? 18 });
  }
  function declineAskedItem() { declinedItems.current.add(askItem.name.toLowerCase()); setAskItem(null); }
  function addAskedItem() {
    const { name, description, hsnCode, unit, sellingPrice, gstRate } = askItem;
    setAskItem(null);
    window.dispatchEvent(new CustomEvent(OPEN_QUICK_CREATE, { detail: { kind: "item", prefill: { name, description, hsnCode, unit, sellingPrice: String(sellingPrice), gstRate } } }));
  }

  // Stock items only: the Electrical Works line itself is not a part.
  const stockItems = inventory.filter((x) => !Number(x.consumables));
  // A line whose item was removed still shows its parts so they can be edited.
  const isConsumablesLine = (it) => {
    const row = inventory.find((x) => x.id === it.inventoryId);
    return row ? Number(row.consumables) > 0 : (it.consumablesUsed || []).length > 0;
  };
  const blankPart = () => ({ inventoryId: "", name: "", unit: "", quantity: 1 });

  function openConsumables(i, parts) {
    setDraft(parts.length ? parts.map((p) => ({ ...p })) : [blankPart()]);
    setConsumableLine(i);
  }
  function setDraftRow(r, patch) { setDraft((d) => d.map((p, idx) => idx === r ? { ...p, ...patch } : p)); }
  function saveConsumables() {
    if (draft.some((p) => p.name && !p.inventoryId)) return toast({ type: "error", title: "Pick each part from the stock list" });
    if (draft.some((p) => p.inventoryId && !(Number(p.quantity) > 0))) return toast({ type: "error", title: "Quantity must be more than zero" });
    const used = draft.filter((p) => p.inventoryId)
      .map(({ inventoryId, name, unit, quantity }) => ({ inventoryId, name, unit, quantity: Number(quantity) }));
    setItem(consumableLine, { consumablesUsed: used });
    setConsumableLine(null);
  }
  function regenerateNumber() {
    setNumberDirty(false);
    setInvoiceNumber(nextInvoiceNumber(allSales.map((s) => s.invoiceNumber), dt.prefix, numberFormat, invoiceDate));
  }

  function activePartyPayload() {
    if (isSupplierParty) return { customerId: null, supplierId: supplierId || null };
    return { customerId: customerId || null, supplierId: null };
  }

  function effectiveTransport() {
    if (isPO) {
      const { sourceSaleId: _a, sourceDocNumber: _b, sourceDocType: _c, sourceDocDate: _d, skipStock: _e, ...rest } = transport;
      return { ...rest, consigneeSameAsBuyer: false };
    }
    if (!isDC) {
      const { sourceSaleId: _a, sourceDocNumber: _b, sourceDocType: _c, sourceDocDate: _d, skipStock: _e, ...rest } = transport;
      return rest;
    }
    return transport;
  }

  function fillShipToFromCompany() {
    if (!active) return;
    const cityLine = [active.city, active.pincode].filter(Boolean).join("-");
    const fullAddr = [active.address, cityLine].filter(Boolean).join(", ");
    setShipToCustomerId("");
    setTransport((t) => ({
      ...t,
      consigneeSameAsBuyer: false,
      consigneeName: active.name || "",
      consigneeAddress: fullAddr,
      consigneePhone: active.phone || "",
      consigneeGst: active.gstNumber || "",
      consigneeStateCode: active.stateCode || gstStateFromGstin(active.gstNumber || "") || "",
      consigneeState: active.state || ""
    }));
  }

  function fillShipToFromCustomer(custId) {
    if (custId === NEW_CUSTOMER) {
      window.dispatchEvent(new CustomEvent(OPEN_QUICK_CREATE, { detail: { kind: "customer" } }));
      return;
    }
    setShipToCustomerId(custId);
    const cust = customers.find((c) => c.id === custId);
    if (!cust) return;
    const stateCode = cust.stateCode || gstStateFromGstin(cust.gstNumber || "") || "";
    const stateName = cust.state || (STATES.find(([c]) => c === stateCode)?.[1] || "");
    setTransport((t) => ({
      ...t,
      consigneeSameAsBuyer: false,
      consigneeName: cust.name || "",
      consigneeAddress: cust.address || "",
      consigneePhone: cust.phone || "",
      consigneeGst: cust.gstNumber || "",
      consigneeStateCode: stateCode,
      consigneeState: stateName
    }));
  }

  function clearShipTo() {
    setShipToCustomerId("");
    setTransport((t) => ({
      ...t,
      consigneeSameAsBuyer: false,
      consigneeName: "",
      consigneeAddress: "",
      consigneePhone: "",
      consigneeGst: "",
      consigneeStateCode: "",
      consigneeState: ""
    }));
  }

  /** Returns the line items to preview or save. On a Delivery Challan, unchecked or zero-qty rows are omitted. */
  function selectedLines() {
    return items.filter((it) => {
      if (!it.name?.trim()) return false;
      if (isDC && (it.included === false || !(Number(it.quantity) > 0))) return false;
      return true;
    });
  }

  /** Builds the PDF of the bill as it is now, for checking. Nothing is saved. */
  async function previewDraft() {
    const named = selectedLines();
    const partyIds = activePartyPayload();
    if ((!partyIds.customerId && !partyIds.supplierId) || named.length === 0) {
      return toast({
        type: "error",
        title: `Pick a ${isSupplierParty ? "supplier" : "customer"} and ${isDC ? "select at least one item with quantity above 0" : "add an item"} to preview`
      });
    }
    setPreviewing(true);
    try {
      const res = await fetch("/api/sales/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          companyId: active.id,
          ...partyIds,
          documentType: docType,
          invoiceNumber: invoiceNumber.trim(),
          invoiceDate,
          dueDate,
          items: named.map((it) => ({
            ...it,
            ...(noRates ? { sellingPrice: 0, gstRate: 0, discount: 0 } : {}),
            consumablesUsed: docType === "Tax Invoice" ? it.consumablesUsed || [] : []
          })),
          discount: noRates ? 0 : (Number(discount) || 0),
          notes: formatInvoiceNotes(notes, effectiveTransport())
        })
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || j.message || "Could not build the preview");
      }
      const url = URL.createObjectURL(await res.blob());
      setPdfPreview({ src: url, name: `${invoiceNumber || "preview"}.pdf` });
    } catch (e) {
      toast({ type: "error", title: "Could not preview", message: e.message });
    } finally { setPreviewing(false); }
  }

  function closePreview() {
    if (pdfPreview?.src) URL.revokeObjectURL(pdfPreview.src);
    setPdfPreview(null);
  }

  async function save() {
    const partyIds = activePartyPayload();
    if (!partyIds.customerId && !partyIds.supplierId) {
      return toast({ type: "error", title: isSupplierParty ? "Pick a supplier" : "Pick a customer" });
    }
    // Rows with no item name (or unchecked / 0-qty rows on a partial Delivery Challan) are not saved.
    const named = selectedLines();
    if (named.length === 0) {
      return toast({
        type: "error",
        title: isDC ? "Select at least one item with quantity greater than 0" : "Add at least one named item"
      });
    }
    if (overPaid) return toast({ type: "error", title: "Amount received is more than the total", message: "Re-edit it, or choose Ignore and save anyway." });
    setSaving(true);
    try {
      // Consumables are issued on a Tax Invoice only; other documents carry none. POs and Delivery Challans carry no rates.
      const lines = named.map((it) => ({
        ...it,
        ...(noRates ? { sellingPrice: 0, gstRate: 0, discount: 0 } : {}),
        consumablesUsed: docType === "Tax Invoice" ? it.consumablesUsed || [] : []
      }));
      const common = {
        invoiceDate,
        dueDate,
        items: lines,
        discount: noRates ? 0 : (Number(discount) || 0),
        notes: formatInvoiceNotes(notes, effectiveTransport()),
        ...(editId && isSupplierParty && !supplierLocked && supplierId ? { supplierId } : {})
      };
      const saved = editId
        ? await api(`/api/sales/${editId}`, { method: "PUT", body: JSON.stringify(common) })
        : await api("/api/sales", {
          method: "POST",
          body: JSON.stringify({
            ...common,
            documentType: docType,
            invoiceNumber: invoiceNumber.trim(),
            ...partyIds,
            amountPaid: Number(amountPaid) || 0,
            convertFromId: (convertFrom && docType === "Tax Invoice") ? convertFrom : null
          })
        });
      toast({ type: "success", title: editId ? `${docType} updated` : `${docType} created`, message: saved.invoiceNumber });
      navReplace(router, `/sales/${saved.id}`);
    } catch (e) {
      toast({ type: "error", title: "Could not save", message: e.message });
    } finally { setSaving(false); }
  }

  if (!active) return <NoCompanySelected />;
  if (loadingEdit) return <div className="text-sm text-muted-foreground">Loading document…</div>;

  const showRates = !noRates && dt.taxable;
  const itemCols = isPO
    ? "grid-cols-[4fr_1fr_0.6fr_0.8fr_5.25rem]"
    : isDC
      ? "grid-cols-[2rem_4fr_1fr_0.7fr_0.8fr_5.25rem]"
      : gstOn
        ? "grid-cols-[3.2fr_0.9fr_0.6fr_0.7fr_0.9fr_0.7fr_0.7fr_1fr_5.25rem]"
        : "grid-cols-[3.2fr_0.9fr_0.6fr_0.7fr_0.9fr_0.7fr_1fr_5.25rem]";
  const challanSources = allSales.filter((s) => !s.documentType || s.documentType === "Tax Invoice" || s.documentType === "Proforma Invoice" || s.documentType === "Purchase Order");
  const namedDcCount = items.filter((i) => i.name?.trim()).length;
  const selectedDcCount = items.filter((i) => i.name?.trim() && i.included !== false && Number(i.quantity) > 0).length;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{editId ? `Edit ${docType}` : `New ${docType}`}</h1>
          <p className="text-sm text-muted-foreground">
            Previous {docType.toLowerCase()} no.: <span className="font-mono text-foreground">{previousNumber || "none yet"}</span>
            {" · "}This one: <span className="font-mono text-foreground">{invoiceNumber || "—"}</span>
          </p>
        </div>
      </div>

      {/* Doc-type pill bar: the open document's type stays highlighted; the type cannot change while editing */}
      <div className="flex flex-wrap gap-2">
        {DOCUMENT_TYPES.map((t) => (
          <button
            key={t.value}
            type="button"
            disabled={!!editId}
            onClick={() => setDocType(t.value)}
            aria-pressed={docType === t.value}
            className={`px-3 py-1.5 rounded-full text-sm border transition-colors disabled:cursor-not-allowed ${
              docType === t.value
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background hover:bg-accent disabled:hover:bg-background"
            } ${editId && docType !== t.value ? "opacity-50" : ""}`}
          >
            {t.value}
            <span className="ml-2 text-[10px] opacity-70">{t.prefix}</span>
          </button>
        ))}
      </div>

      <div className="space-y-4">
        <Card>
          <CardHeader><CardTitle>Document details</CardTitle></CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Field label={`${docType} number *`} hint="Auto-numbered; ↻ restores the next number">
              <div className="flex gap-2">
                <Input disabled={!!editId} value={invoiceNumber} onChange={(e) => { setInvoiceNumber(e.target.value); setNumberDirty(true); }} />
                {!editId && (
                  <Button type="button" variant="outline" size="icon" onClick={regenerateNumber} title="Auto-generate">
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </Field>
            {isSupplierParty ? (
              <Field label="Supplier (Receiver) *">
                <div className="space-y-1">
                  <Select
                    disabled={Boolean(editId && supplierLocked)}
                    value={supplierId}
                    onChange={(e) => {
                      if (e.target.value === NEW_SUPPLIER) {
                        window.dispatchEvent(new CustomEvent(OPEN_QUICK_CREATE, { detail: { kind: "supplier" } }));
                      } else {
                        setSupplierId(e.target.value);
                        setCustomerId("");
                      }
                    }}
                  >
                    <option value="">Select supplier…</option>
                    <option value={NEW_SUPPLIER}>+ Add new supplier…</option>
                    {supplierId && fallbackSupplier?.id === supplierId && !suppliers.some((x) => x.id === supplierId) && (
                      <option value={fallbackSupplier.id}>{fallbackSupplier.name}{fallbackSupplier.gstNumber ? ` · ${fallbackSupplier.gstNumber}` : ""}</option>
                    )}
                    {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.gstNumber ? ` · ${s.gstNumber}` : ""}</option>)}
                  </Select>
                  {isDC && !editId && (
                    <button type="button" className="text-xs text-primary hover:underline" onClick={() => setSupplierId("")}>
                      Switch to Customer receiver
                    </button>
                  )}
                </div>
              </Field>
            ) : (
              <Field label="Customer *">
                <Select disabled={!!editId} value={customerId} onChange={(e) => e.target.value === NEW_CUSTOMER
                  ? window.dispatchEvent(new CustomEvent(OPEN_QUICK_CREATE, { detail: { kind: "customer" } }))
                  : setCustomerId(e.target.value)}>
                  <option value="">Select customer…</option>
                  <option value={NEW_CUSTOMER}>+ Add new customer…</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.gstNumber ? ` · ${c.gstNumber}` : ""}</option>)}
                </Select>
              </Field>
            )}
            {isDC && !editId && (
              <Field label="Against Invoice / PI / PO (optional)" hint="Prefill items and quantities for full or partial delivery">
                <Select
                  value={sourceSaleId}
                  onChange={(e) => e.target.value ? loadChallanSource(e.target.value) : clearChallanSource()}
                >
                  <option value="">Standalone Delivery Challan</option>
                  {challanSources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.invoiceNumber} · {s.documentType || "Tax Invoice"}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Date"><Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></Field>
            <Field label={dt.value === "Purchase Order" ? "Expected delivery" : "Due date"}>
              <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            {dt.value === "Quotation" && (
              <Field label="Valid till" hint="Printed on the quotation as a note: “This quotation is valid till …”">
                <Input type="date" value={transport.validTill} onChange={(e) => setTransport({ ...transport, validTill: e.target.value })} />
              </Field>
            )}
          </CardContent>
        </Card>

        {isSupplierParty && (
          <Card>
            <CardHeader className="flex justify-between items-start flex-row flex-wrap gap-3">
              <div>
                <CardTitle>{isDC ? "Challan Parties" : "PO Parties"} — Receiver (Supplier) &amp; Ship To (Project Address)</CardTitle>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Leave Ship To blank to omit it on the PDF, or fill using Company details, Customer list, or manual entry.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  className="w-52 h-8 text-xs"
                  aria-label="Fill Ship To from customer"
                  value={shipToCustomerId}
                  onChange={(e) => fillShipToFromCustomer(e.target.value)}
                >
                  <option value="">Fill Ship To from customer…</option>
                  <option value={NEW_CUSTOMER}>+ Add new customer…</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.gstNumber ? ` · ${c.gstNumber}` : ""}</option>)}
                </Select>
                <Button type="button" variant="outline" size="sm" onClick={fillShipToFromCompany}>
                  Company details
                </Button>
                {(shipToCustomerId || transport.consigneeName || transport.consigneeAddress || transport.consigneePhone || transport.consigneeGst || transport.consigneeStateCode) && (
                  <Button type="button" variant="ghost" size="sm" onClick={clearShipTo}>
                    Clear
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="grid gap-6 lg:grid-cols-3">
              <div className="rounded-md border bg-muted/20 p-4 space-y-1.5 text-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Receiver (Supplier)</div>
                {supplier ? (
                  <>
                    <div className="font-semibold text-base">{supplier.name}</div>
                    {supplier.address && <div className="text-xs text-muted-foreground whitespace-pre-line">{supplier.address}</div>}
                    {supplier.gstNumber && <div className="text-xs"><span className="text-muted-foreground">GSTIN:</span> {supplier.gstNumber}</div>}
                    {supplier.phone && <div className="text-xs"><span className="text-muted-foreground">Phone:</span> {supplier.phone}</div>}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">Select a supplier above to populate receiver details.</p>
                )}
              </div>
              <div className="lg:col-span-2 grid gap-4 md:grid-cols-2">
                <Field label="Project / Site Name (Ship To)">
                  <Input
                    placeholder="Project / site name (optional)"
                    value={transport.consigneeName}
                    onChange={(e) => { setShipToCustomerId(""); setTransport({ ...transport, consigneeSameAsBuyer: false, consigneeName: e.target.value }); }}
                  />
                </Field>
                <Field label="Site Contact / Phone">
                  <Input
                    placeholder="Phone (optional)"
                    value={transport.consigneePhone}
                    onChange={(e) => { setShipToCustomerId(""); setTransport({ ...transport, consigneeSameAsBuyer: false, consigneePhone: e.target.value }); }}
                  />
                </Field>
                <Field label="Ship To GSTIN (optional)">
                  <Input
                    placeholder="GSTIN (optional)"
                    value={transport.consigneeGst}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase();
                      setShipToCustomerId("");
                      setTransport({
                        ...transport,
                        consigneeSameAsBuyer: false,
                        consigneeGst: v,
                        consigneeStateCode: v.length >= 2 ? v.substring(0, 2) : transport.consigneeStateCode
                      });
                    }}
                  />
                </Field>
                <Field label="Delivery State">
                  <Select
                    value={transport.consigneeStateCode || ""}
                    onChange={(e) => {
                      const code = e.target.value;
                      const s = STATES.find(([c]) => c === code);
                      setShipToCustomerId("");
                      setTransport({ ...transport, consigneeSameAsBuyer: false, consigneeStateCode: code, consigneeState: s ? s[1] : "" });
                    }}
                  >
                    <option value="">— Leave empty —</option>
                    {STATES.map(([code, name]) => <option key={code} value={code}>{code} — {name}</option>)}
                  </Select>
                </Field>
                <div className="md:col-span-2">
                  <Field label="Project Delivery Address (Ship To)">
                    <Textarea
                      rows={2}
                      placeholder="Enter project / site delivery address (optional)"
                      value={transport.consigneeAddress}
                      onChange={(e) => { setShipToCustomerId(""); setTransport({ ...transport, consigneeSameAsBuyer: false, consigneeAddress: e.target.value }); }}
                    />
                  </Field>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="flex justify-between items-center flex-row">
            <CardTitle>{isPO ? "Dispatch & Order Terms" : "Transport & Consignee Details"}</CardTitle>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowTransport(!showTransport)}
            >
              {showTransport ? "Hide details" : isPO ? "Add dispatch / order terms" : "Add dispatch / consignee details"}
            </Button>
          </CardHeader>
          {showTransport && (
            <CardContent className="space-y-6">
              <div className="grid gap-4 md:grid-cols-3">
                <Field label="Challan Number"><Input value={transport.challanNumber} onChange={(e) => setTransport({ ...transport, challanNumber: e.target.value })} /></Field>
                <Field label="Challan Date"><Input type="date" value={transport.challanDate} onChange={(e) => setTransport({ ...transport, challanDate: e.target.value })} /></Field>
                <Field label="Credit Days / Terms"><Input placeholder="e.g. 45 Days" value={transport.paymentTerms} onChange={(e) => setTransport({ ...transport, paymentTerms: e.target.value })} /></Field>
                
                <Field label="Order Number"><Input value={transport.orderNumber} onChange={(e) => setTransport({ ...transport, orderNumber: e.target.value })} /></Field>
                <Field label="Order Date"><Input type="date" value={transport.orderDate} onChange={(e) => setTransport({ ...transport, orderDate: e.target.value })} /></Field>
                <Field label="Transporter Name"><Input placeholder="e.g. PORTER" value={transport.transporter} onChange={(e) => setTransport({ ...transport, transporter: e.target.value })} /></Field>

                <Field label="L.R. Number"><Input value={transport.lrNumber} onChange={(e) => setTransport({ ...transport, lrNumber: e.target.value })} /></Field>
                <Field label="L.R. Date"><Input type="date" value={transport.lrDate} onChange={(e) => setTransport({ ...transport, lrDate: e.target.value })} /></Field>
                <Field label="E-way Bill Number"><Input value={transport.ewayNumber} onChange={(e) => setTransport({ ...transport, ewayNumber: e.target.value })} /></Field>
              </div>

              {!isSupplierParty && (
              <div className="border-t pt-4 space-y-4">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="consigneeSameAsBuyer"
                    checked={transport.consigneeSameAsBuyer}
                    onChange={(e) => setTransport({ ...transport, consigneeSameAsBuyer: e.target.checked })}
                    className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
                  />
                  <label htmlFor="consigneeSameAsBuyer" className="text-sm font-medium select-none">
                    Consignee Details (Ship To) same as Buyer (Bill To)
                  </label>
                </div>

                {!transport.consigneeSameAsBuyer && (
                  <div className="grid gap-4 md:grid-cols-2">
                    <Field label="Consignee Name"><Input required value={transport.consigneeName} onChange={(e) => setTransport({ ...transport, consigneeName: e.target.value })} /></Field>
                    <Field label="Consignee Phone"><Input value={transport.consigneePhone} onChange={(e) => setTransport({ ...transport, consigneePhone: e.target.value })} /></Field>
                    <Field label="Consignee GSTIN">
                      <Input
                        value={transport.consigneeGst}
                        onChange={(e) => {
                          const v = e.target.value.toUpperCase();
                          setTransport({
                            ...transport,
                            consigneeGst: v,
                            consigneeStateCode: v.length >= 2 ? v.substring(0, 2) : transport.consigneeStateCode
                          });
                        }}
                      />
                    </Field>
                    <Field label="Consignee State">
                      <Select
                        value={transport.consigneeStateCode || ""}
                        onChange={(e) => {
                          const code = e.target.value;
                          const s = STATES.find(([c]) => c === code);
                          setTransport({ ...transport, consigneeStateCode: code, consigneeState: s ? s[1] : "" });
                        }}
                      >
                        <option value="">—</option>
                        {STATES.map(([code, name]) => <option key={code} value={code}>{code} — {name}</option>)}
                      </Select>
                    </Field>
                    <div className="md:col-span-2">
                      <Field label="Consignee Address"><Textarea rows={2} value={transport.consigneeAddress} onChange={(e) => setTransport({ ...transport, consigneeAddress: e.target.value })} /></Field>
                    </div>
                  </div>
                )}
              </div>
              )}
            </CardContent>
          )}
        </Card>

      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between flex-wrap gap-2">
          <div>
            <CardTitle>Items</CardTitle>
            {isDC && (
              <p className="text-xs text-muted-foreground mt-0.5">
                {selectedDcCount} of {namedDcCount} item{namedDcCount === 1 ? "" : "s"} selected for delivery — uncheck items not in this trip or adjust quantities freely.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {isDC && namedDcCount > 0 && (
              <>
                <Button type="button" size="sm" variant="outline" onClick={() => setItems((arr) => arr.map((it) => ({ ...it, included: true })))}>
                  Select all
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setItems((arr) => arr.map((it) => ({ ...it, included: false })))}>
                  Uncheck all
                </Button>
              </>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => insertRow(items.length)}>
              <Plus className="h-3.5 w-3.5" /> Add item row
            </Button>
            {!noRates && (
              <Button size="sm" variant="outline" onClick={() => setShowCost((s) => !s)}>
                {showCost ? "Hide purchase rate" : "Show purchase rate"}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-2" data-grid>
          <datalist id="gst-unit-list">
            {GST_UNITS.map((u) => (
              <option key={u} value={u} />
            ))}
          </datalist>
          <div className={`grid gap-2 [&>*]:min-w-0 text-xs text-muted-foreground px-2 ${itemCols}`}>
            {isDC && <div title="Include item in Delivery Challan">✓</div>}
            <div>Item</div>
            <div>HSN</div>
            <div>Qty</div>
            <div>Unit</div>
            {showRates && (
              <><div>Rate</div>{dt.taxable && gstOn && <div>GST%</div>}<div>Disc</div><div className="text-right">Total</div></>
            )}
            <div />
          </div>
          {items.map((it, i) => (
            <div key={i} data-grid-row className={`grid gap-2 items-start [&>*]:min-w-0 ${itemCols} ${isDC && it.included === false ? "opacity-50" : ""}`}>
              {isDC && (
                <div className="flex justify-center pt-2">
                  <input
                    type="checkbox"
                    aria-label={`Include ${it.name || `row ${i + 1}`} in challan`}
                    className="h-4 w-4 accent-primary cursor-pointer"
                    checked={it.included !== false}
                    onChange={(e) => setItem(i, { included: e.target.checked })}
                  />
                </div>
              )}
              <div className="min-w-0">
                <ItemSearch
                  value={it.name}
                  items={inventory.filter((x) => Number(x.consumables) !== 2)}
                  onText={(name) => setItem(i, { name, inventoryId: "", consumablesUsed: [] })}
                  onPick={(inv) => pickInventory(i, inv)}
                  onBlur={() => checkNewItem(i)}
                />
                <Textarea
                  rows={it.description && it.description.includes("\n") ? 2 : 1}
                  placeholder="Product description (optional)"
                  value={it.description || ""}
                  onChange={(e) => setItem(i, { description: e.target.value })}
                  className="mt-1 min-h-[30px] py-1 px-2 text-xs text-muted-foreground resize-y"
                />
                {isDC && it.sourceQty !== undefined && (
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    Source Qty: {it.sourceQty}
                    {it.prevDelivered > 0 ? ` · Prev. delivered: ${it.prevDelivered} · Remaining: ${it.remainingQty}` : ""}
                  </div>
                )}
                {showCost && !noRates && (() => {
                  // Linked item, or else a stock item whose name / SKU matches the typed text (typing clears the link).
                  const typed = (it.name || "").trim().toLowerCase();
                  const stock = inventory.find((x) => x.id === it.inventoryId)
                    || (typed && inventory.find((x) => x.name?.trim().toLowerCase() === typed || (x.sku && x.sku.trim().toLowerCase() === typed)));
                  if (!stock) return <div className="mt-1 text-[11px] text-muted-foreground">Purchase rate: not a stock item</div>;
                  const buy = Number(stock.purchasePrice) || 0;
                  const sell = Number(it.sellingPrice) || 0;
                  return (
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      Purchase rate {buy > 0 ? formatINR(buy) : "not recorded"}
                      {buy > 0 ? ` · margin ${(((sell - buy) / buy) * 100).toFixed(1)}%` : ""}
                      <span className="text-amber-700"> (preview only, not printed)</span>
                    </div>
                  );
                })()}
                {isConsumablesLine(it) && docType === "Tax Invoice" && (
                  <button type="button" onClick={() => openConsumables(i, it.consumablesUsed || [])} className="mt-1 text-xs text-primary hover:underline">
                    Consumables: {(it.consumablesUsed || []).length} part(s) · edit
                  </button>
                )}
              </div>
              <Input value={it.hsnCode} onChange={(e) => setItem(i, { hsnCode: e.target.value })} />
              <Input
                type="number"
                min={0}
                step="0.01"
                value={it.quantity}
                onChange={(e) => {
                  const q = Number(e.target.value);
                  setItem(i, { quantity: q, ...(isDC && e.target.value !== "" ? { included: q > 0 } : {}) });
                }}
              />
              <Input
                list="gst-unit-list"
                placeholder="Unit"
                value={it.unit ?? ""}
                onChange={(e) => setItem(i, { unit: e.target.value.toUpperCase() })}
              />
              {showRates && (
                <>
                  <Input type="number" min={0} step="0.01" value={it.sellingPrice} onChange={(e) => setItem(i, { sellingPrice: Number(e.target.value) })} />
                  {dt.taxable && gstOn && (
                    <Select value={it.gstRate} onChange={(e) => setItem(i, { gstRate: Number(e.target.value) })}>
                      {GST_SLABS.map((r) => <option key={r} value={r}>{r}%</option>)}
                    </Select>
                  )}
                  <Input type="number" min={0} step="0.01" value={it.discount} onChange={(e) => setItem(i, { discount: Number(e.target.value) })} />
                  <div className="text-right pt-2 text-sm">{formatINR(computed.items[i]?.total || 0)}</div>
                </>
              )}
              <div className="flex">
                <Button variant="ghost" size="icon" className="h-8 w-7" title="Insert row above" onClick={() => insertRow(i)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon" className="h-8 w-7" title="Insert row below" onClick={() => insertRow(i + 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon" className="h-8 w-7" title="Delete row" onClick={() => setItems((a) => a.filter((_, idx) => idx !== i))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3 items-start">
        <div className="space-y-4 lg:col-span-2">
        <Card>
          <CardHeader><CardTitle>Notes</CardTitle></CardHeader>
          <CardContent>
            <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={`Visible on the ${docType.toLowerCase()}.`} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Payment</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {!noRates && (
              <Field label="Document-level discount (₹)">
                <Input type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(Number(e.target.value))} />
              </Field>
            )}
            {editId && dt.affectsOutstanding ? (
              <p className="text-xs text-muted-foreground">Payments are recorded on the invoice page, not here.</p>
            ) : dt.affectsOutstanding ? (
              <>
              <Field label="Amount received (₹)">
                <Input ref={paidInput} type="number" min={0} step="0.01" value={amountPaid}
                  onChange={(e) => { setAmountPaid(Number(e.target.value)); setExcessOk(false); }} />
              </Field>
              {overPaid && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded p-3 space-y-2">
                  <div>⚠️ <strong>{formatINR(amountPaid)}</strong> is more than the bill total <strong>{formatINR(computed.grandTotal)}</strong>. Re-edit the amount, or ignore and save it as it is.</div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => { paidInput.current?.focus(); paidInput.current?.select(); }}>Re-edit amount</Button>
                    <Button size="sm" variant="outline" onClick={() => setExcessOk(true)}>Ignore and save anyway</Button>
                  </div>
                </div>
              )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {isPO
                  ? "Purchase Order has no rates or payments — record the supplier bill under Purchases when goods arrive."
                  : isDC
                    ? (transport.skipStock
                      ? `Delivery Challan has no rates or payments (stock already handled by ${transport.sourceDocNumber || "source document"}).`
                      : "Delivery Challan has no rates or payments.")
                    : `${dt.value} doesn't track payments — convert to a Tax Invoice when goods/services are delivered.`}
              </p>
            )}
          </CardContent>
        </Card>
        </div>
        <Card>
          <CardHeader><CardTitle>Summary</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {noRates ? (
              <>
                <Row label={isDC ? "Selected items" : "Total items"} value={selectedLines().length} />
                <Row label="Total quantity" value={selectedLines().reduce((s, i) => s + (Number(i.quantity) || 0), 0).toFixed(2)} />
                <div className="text-[11px] text-muted-foreground pt-1">
                  {isDC
                    ? (transport.skipStock
                      ? `Delivery Challan against ${transport.sourceDocNumber || "source document"} — no rates or amounts printed; stock already handled.`
                      : "Delivery Challan — no rates or amounts printed.")
                    : "Purchase Order — no rates or amounts printed."}
                </div>
              </>
            ) : (
              <>
                <Row label="Selected items" value={selectedLines().length} />
                <Row label="Total quantity" value={selectedLines().reduce((s, i) => s + (Number(i.quantity) || 0), 0).toFixed(2)} />
                {computed.invoiceDiscount > 0 && (<>
                  <Row label="Gross value" value={formatINR(computed.gross)} />
                  <Row label="Less: discount" value={"- " + formatINR(computed.invoiceDiscount)} />
                </>)}
                <Row label="Taxable value" value={formatINR(computed.subtotal)} />
                {dt.taxable && gstOn && (computed.interstate
                  ? <Row label="IGST" value={formatINR(computed.igst)} />
                  : (<><Row label="CGST" value={formatINR(computed.cgst)} /><Row label="SGST" value={formatINR(computed.sgst)} /></>))}
                {dt.taxable && computed.roundOff !== 0 && <Row label="Round off" value={formatINR(computed.roundOff)} />}
                <div className="border-t pt-2">
                  <Row label={<strong>Grand Total</strong>} value={<strong>{formatINR(computed.grandTotal)}</strong>} />
                </div>
                <div className="text-[11px] text-muted-foreground pt-1">
                  {!dt.taxable
                    ? (isDC && transport.skipStock
                      ? `Delivery Challan against ${transport.sourceDocNumber || "source document"} — no GST, stock already managed.`
                      : "Non-taxable document — no GST applied.")
                    : !gstOn
                      ? "No GST: add the company GSTIN in Company settings to bill with GST."
                      : (computed.interstate ? "Interstate (IGST)" : "Intrastate (CGST + SGST)")}
                </div>
              </>
            )}
            <Button type="button" variant="outline" className="w-full mt-3" onClick={previewDraft} disabled={previewing || saving}>
              {previewing ? "Building preview…" : `Preview ${docType.toLowerCase()}`}
            </Button>
            <Button data-accept className="w-full mt-3" onClick={save} disabled={saving || overPaid}>{saving ? "Saving…" : `Save ${docType}`}</Button>
          </CardContent>
        </Card>
      </div>

      <PdfPreview src={pdfPreview?.src} fileName={pdfPreview?.name} onClose={closePreview} />
      <Dialog open={!!askItem} onClose={declineAskedItem} title="Add to inventory?" size="sm"
        footer={<><Button variant="outline" onClick={declineAskedItem}>No</Button><Button onClick={addAskedItem}>Yes, add item</Button></>}>
        <p className="text-sm">&ldquo;{askItem?.name}&rdquo; is not in your inventory. Add it now? The form opens with these details filled in.</p>
      </Dialog>
      <Dialog open={consumableLine !== null} onClose={() => setConsumableLine(null)} title="Consumables used on Electrical Works" size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setConsumableLine(null)}>Cancel</Button>
            <Button onClick={saveConsumables}>Done</Button>
          </>
        }>
        <p className="text-xs text-muted-foreground mb-3">
          Parts used on this work are issued from stock. They are not printed on the invoice; the Electrical Works line is what the customer sees.
        </p>
        <div className="space-y-2">
          <div className="grid grid-cols-[3fr_0.9fr_0.7fr_2.4rem] gap-2 text-xs text-muted-foreground px-1">
            <div>Part</div><div>Qty</div><div>Unit</div><div />
          </div>
          {draft.map((p, r) => {
            const inStock = stockItems.find((x) => x.id === p.inventoryId);
            const short = inStock && Number(p.quantity) > Number(inStock.quantity);
            return (
              <div key={r} className="grid grid-cols-[3fr_0.9fr_0.7fr_2.4rem] gap-2 items-start">
                <div className="min-w-0">
                  <ItemSearch
                    value={p.name}
                    items={stockItems}
                    placeholder="Search part…"
                    onText={(name) => setDraftRow(r, { name, inventoryId: "", unit: "" })}
                    onPick={(inv) => setDraftRow(r, { inventoryId: inv.id, name: inv.name, unit: inv.unit || "PCS" })}
                  />
                  {inStock && (
                    <div className={`text-[11px] mt-1 ${short ? "text-amber-600" : "text-muted-foreground"}`}>
                      In stock: {inStock.quantity} {inStock.unit || "PCS"}{short ? " — stock will go negative" : ""}
                    </div>
                  )}
                </div>
                <Input type="number" min={0} step="0.01" value={p.quantity} onChange={(e) => setDraftRow(r, { quantity: Number(e.target.value) })} />
                <div className="pt-2 text-sm">{p.unit}</div>
                <Button variant="ghost" size="icon" onClick={() => setDraft((d) => d.filter((_, idx) => idx !== r))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
        </div>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => setDraft((d) => [...d, blankPart()])}>
          <Plus className="h-3.5 w-3.5" /> Add part
        </Button>
      </Dialog>
    </div>
  );
}

function Row({ label, value }) {
  return <div className="flex justify-between"><span className="text-muted-foreground">{label}</span><span>{value}</span></div>;
}
