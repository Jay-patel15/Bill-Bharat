/**
 * Pure math & GST reconciliation for AI-extracted purchase invoices.
 * Fixes common vision/OCR issues deterministically before showing items for review:
 *  - Distinguishes Disc% (e.g. 59% off gross) from flat rupee discounts (₹59) using printed lineAmount
 *  - Infers GST% from tax summary blocks (CGST+SGST or IGST) without blindly defaulting to 18%
 *  - Doubles mistakenly halved CGST/SGST rates (e.g. 9% -> 18% when summary is CGST 9% + SGST 9%)
 *  - Adjusts tax-inclusive line rates/amounts when taxIncludedInRate is true
 */

const STANDARD_SLABS = [0, 0.25, 3, 5, 12, 18, 28];

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** Parse currency/comma/percent formatted strings cleanly; returns null if empty/absent. */
export function cleanNum(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v).replace(/[₹,%]/g, "").replace(/Rs\.?/gi, "").replace(/\s+/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** Snap an empirical GST rate within 0.6% to a standard Indian GST slab. */
export function snapGstSlab(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n < 0) return 0;
  for (const slab of STANDARD_SLABS) {
    if (Math.abs(n - slab) <= 0.6) return slab;
  }
  return round2(n);
}

const MONTHS = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

/** Convert DD/MM/YYYY, DD-MMM-YYYY, etc. to ISO YYYY-MM-DD when possible. */
export function normalizeDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const [, dd, mm, yy] = dmy;
    const yyyy = yy.length === 2 ? `20${yy}` : yy;
    return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  }
  const mmm = s.match(/^(\d{1,2})[\s./-]([A-Za-z]{3})[a-z]*[\s.,/-]*(\d{2,4})$/);
  if (mmm && MONTHS[mmm[2].toLowerCase()]) {
    const yyyy = mmm[3].length === 2 ? `20${mmm[3]}` : mmm[3];
    return `${yyyy}-${MONTHS[mmm[2].toLowerCase()]}-${mmm[1].padStart(2, "0")}`;
  }
  return s;
}

function closestSlabDist(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n < 0) return Infinity;
  let best = Infinity;
  for (const slab of STANDARD_SLABS) {
    best = Math.min(best, Math.abs(n - slab));
  }
  return best;
}

/** Detect invoice-wide GST rate from explicit summary rates or tax/taxBase ratio. Returns null if unknown. */
function detectSummaryGstRate(raw, docTax, taxBase, docTotal, docRoundOff, extraCharges = 0) {
  const igstRate = cleanNum(raw.igstRate);
  if (igstRate !== null && igstRate > 0) return snapGstSlab(igstRate);

  const cgstRate = cleanNum(raw.cgstRate) ?? 0;
  const sgstRate = cleanNum(raw.sgstRate) ?? 0;
  if (cgstRate > 0 || sgstRate > 0) return snapGstSlab(cgstRate + sgstRate);

  const summaryRate = cleanNum(raw.summaryGstRate);
  // Only accept summaryGstRate === 0 when there is actually zero rupee tax on the bill.
  if (summaryRate !== null && (summaryRate > 0 || (summaryRate === 0 && docTax === 0))) {
    return snapGstSlab(summaryRate);
  }

  if (docTax === 0 && (taxBase > 0 || docTotal > 0)) return 0;

  if (docTax > 0 && taxBase > 0) {
    const pctBase = (docTax / taxBase) * 100;
    if (extraCharges > 0) {
      const pctWithExtra = (docTax / (taxBase + extraCharges)) * 100;
      if (closestSlabDist(pctWithExtra) < closestSlabDist(pctBase)) {
        return snapGstSlab(pctWithExtra);
      }
    }
    return snapGstSlab(pctBase);
  }
  if (docTax > 0 && docTotal > docTax) {
    const inferredSub = docTotal - docTax - docRoundOff;
    if (inferredSub > 0) return snapGstSlab((docTax / inferredSub) * 100);
  }
  return null;
}

const PURE_CHARGE_NAME_RE = /^(?:freight|transport(?:ation)?|cartage|delivery|packing|forwarding|courier|loading|unloading|handling|hamali)(?:\s*(?:&|and|\/)?\s*(?:freight|transport(?:ation)?|cartage|delivery|packing|forwarding|courier|loading|unloading|handling|hamali|charges?|cost|fee|exp(?:enses?)?))*$/i;

/** Reconcile one item's rate, discount (% vs ₹), and GST rate against its printed lineAmount and invoice summary. */
function reconcileItem(it, { summaryRate, docTax, allItemsHaveSummaryCheck, taxIncludedInRate }) {
  const quantityRaw = cleanNum(it.quantity);
  const quantity = quantityRaw !== null && quantityRaw > 0 ? quantityRaw : 1;

  // Determine item GST% without ever defaulting blindly to 18.
  let gstRate = cleanNum(it.gstRate);
  if (gstRate === null) {
    gstRate = summaryRate ?? 0;
  } else if (summaryRate !== null && summaryRate > 0) {
    if (Math.abs(gstRate * 2 - summaryRate) < 0.25) {
      // Model extracted half-rate (e.g. CGST @ 9% -> 9 instead of 18).
      gstRate = summaryRate;
    } else if (gstRate === 0 && docTax > 0 && allItemsHaveSummaryCheck) {
      // Invoice charges tax across items (no GST% column on item rows), model put 0 on rows.
      gstRate = summaryRate;
    }
  }
  gstRate = gstRate >= 0 ? snapGstSlab(gstRate) : 0;

  let purchasePrice = cleanNum(it.purchasePrice ?? it.rate) ?? 0;
  const lineAmount = cleanNum(it.lineAmount ?? it.taxableAmount);
  const pct = cleanNum(it.discountPercent);
  const flatAmt = cleanNum(it.discountAmount);
  const ambigDisc = cleanNum(it.discount);

  if (purchasePrice === 0 && lineAmount !== null && lineAmount > 0 && quantity > 0) {
    const netUnit = lineAmount / quantity;
    purchasePrice = taxIncludedInRate && gstRate > 0 ? round2(netUnit / (1 + gstRate / 100)) : round2(netUnit);
  } else if (taxIncludedInRate && purchasePrice > 0 && gstRate > 0) {
    purchasePrice = round2(purchasePrice / (1 + gstRate / 100));
  }

  const gross = round2(quantity * purchasePrice);
  let targetTaxable = null;
  if (lineAmount !== null && lineAmount > 0) {
    if (taxIncludedInRate && gstRate > 0) {
      targetTaxable = round2(lineAmount / (1 + gstRate / 100));
    } else if (
      gross > 0
      && gstRate > 0
      && lineAmount > gross + 0.5
      && Math.abs(round2(gross * (1 + gstRate / 100)) - lineAmount) <= Math.max(1, lineAmount * 0.01)
    ) {
      // Rate column is pre-tax, while the row's Amount column prints tax-inclusive total.
      targetTaxable = round2(lineAmount / (1 + gstRate / 100));
    } else {
      targetTaxable = round2(lineAmount);
    }
  }

  let discountMode = "flat";
  let discountValue = 0;
  let discount = 0;

  if (targetTaxable !== null && gross > 0) {
    const tol = Math.max(0.5, targetTaxable * 0.005);
    const pctTaxable = pct !== null && pct > 0 && pct <= 100 ? round2(gross * (1 - pct / 100)) : null;
    const flatTaxable = flatAmt !== null && flatAmt > 0 ? round2(gross - flatAmt) : null;
    const ambigPctTaxable = ambigDisc !== null && ambigDisc > 0 && ambigDisc <= 100 ? round2(gross * (1 - ambigDisc / 100)) : null;
    const ambigFlatTaxable = ambigDisc !== null && ambigDisc > 0 ? round2(gross - ambigDisc) : null;

    if (pctTaxable !== null && Math.abs(pctTaxable - targetTaxable) <= tol) {
      discountMode = "percent";
      discountValue = pct;
      discount = Math.max(0, round2(gross - targetTaxable));
    } else if (
      ambigPctTaxable !== null
      && Math.abs(ambigPctTaxable - targetTaxable) <= tol
      && (ambigFlatTaxable === null || Math.abs(ambigFlatTaxable - targetTaxable) > tol)
    ) {
      discountMode = "percent";
      discountValue = ambigDisc;
      discount = Math.max(0, round2(gross - targetTaxable));
    } else if (flatTaxable !== null && Math.abs(flatTaxable - targetTaxable) <= tol) {
      discountMode = "flat";
      discountValue = flatAmt;
      discount = flatAmt;
    } else if (ambigFlatTaxable !== null && Math.abs(ambigFlatTaxable - targetTaxable) <= tol) {
      discountMode = "flat";
      discountValue = ambigDisc;
      discount = ambigDisc;
    } else if (gross - targetTaxable > 0.05) {
      const diff = round2(gross - targetTaxable);
      discountMode = pct > 0 ? "percent" : "flat";
      discountValue = pct > 0 ? pct : diff;
      discount = diff;
    }
  } else if (pct !== null && pct > 0 && pct <= 100) {
    discountMode = "percent";
    discountValue = pct;
    discount = round2((gross * pct) / 100);
  } else if (flatAmt !== null && flatAmt > 0) {
    discountMode = "flat";
    discountValue = flatAmt;
    discount = flatAmt;
  } else if (ambigDisc !== null && ambigDisc > 0) {
    discountMode = "flat";
    discountValue = ambigDisc;
    discount = ambigDisc;
  }

  return {
    name: String(it.name || "").trim(),
    hsnCode: String(it.hsnCode || "").replace(/\s+/g, "").trim(),
    quantity,
    unit: String(it.unit || "PCS").trim().toUpperCase() || "PCS",
    purchasePrice,
    gstRate,
    discount,
    discountMode,
    discountValue
  };
}

/** Reconcile extracted AI purchase JSON into accurate, verifiable numbers for the review UI. */
export function reconcileExtractedPurchase(raw = {}, buyerContext = {}) {
  const docCgst = cleanNum(raw.cgst) ?? 0;
  const docSgst = cleanNum(raw.sgst) ?? 0;
  const docIgst = cleanNum(raw.igst) ?? 0;
  const docTax = round2(docCgst + docSgst + docIgst);
  const docSubtotal = cleanNum(raw.subtotal) ?? 0;
  const explicitTaxable = cleanNum(raw.taxableValue) ?? 0;
  const invoiceDiscount = cleanNum(raw.invoiceDiscount ?? raw.discount) ?? 0;
  const docRoundOff = cleanNum(raw.roundOff) ?? 0;
  const docTotal = cleanNum(raw.total) ?? 0;
  const taxIncludedInRate = Boolean(raw.taxIncludedInRate);

  const rawItemsAll = Array.isArray(raw.items) ? raw.items : [];
  let extraCharges = cleanNum(raw.extraCharges) ?? 0;
  const rawItems = [];
  for (const it of rawItemsAll) {
    const nm = String(it?.name || "").trim();
    const hsn = String(it?.hsnCode || "").replace(/\s+/g, "").trim();
    const amt = cleanNum(it?.lineAmount ?? it?.taxableAmount) ?? ((cleanNum(it?.quantity) ?? 1) * (cleanNum(it?.purchasePrice ?? it?.rate) ?? 0));
    if (PURE_CHARGE_NAME_RE.test(nm) && !hsn && amt > 0) {
      if ((cleanNum(raw.extraCharges) ?? 0) === 0) extraCharges = round2(extraCharges + amt);
      continue;
    }
    rawItems.push(it);
  }
  extraCharges = round2(extraCharges);

  const sumPrintedLines = round2(rawItems.reduce((s, it) => s + (cleanNum(it.lineAmount ?? it.taxableAmount) ?? 0), 0));
  // Bills with a discount after subtotal tax (subtotal - invoiceDiscount), not the gross subtotal.
  const taxBase = explicitTaxable > 0
    ? explicitTaxable
    : docSubtotal > 0
      ? Math.max(0, round2(docSubtotal - invoiceDiscount))
      : Math.max(0, round2(sumPrintedLines - invoiceDiscount));

  const summaryRate = detectSummaryGstRate(raw, docTax, taxBase, docTotal, docRoundOff, extraCharges);

  // Check if all items lack a meaningful GST rate while summary charges tax across the taxable base.
  const allMissingOrZeroRate = rawItems.length > 0 && rawItems.every((it) => {
    const r = cleanNum(it.gstRate);
    return r === null || r === 0;
  });
  const baseForUniform = explicitTaxable > 0 ? explicitTaxable : Math.max(0, round2(sumPrintedLines - invoiceDiscount));
  const allItemsHaveSummaryCheck = Boolean(
    allMissingOrZeroRate
    && summaryRate > 0
    && docTax > 0
    && (baseForUniform === 0
      || Math.abs((baseForUniform * summaryRate) / 100 - docTax) <= Math.max(2, docTax * 0.02)
      || (extraCharges > 0 && Math.abs(((baseForUniform + extraCharges) * summaryRate) / 100 - docTax) <= Math.max(2, docTax * 0.02)))
  );

  const items = rawItems.map((it) => reconcileItem(it, {
    summaryRate,
    docTax,
    allItemsHaveSummaryCheck,
    taxIncludedInRate
  }));

  let extraChargesTaxable = false;
  if (extraCharges > 0 && summaryRate > 0 && docTax > 0 && baseForUniform > 0) {
    const taxWithoutExtra = round2((baseForUniform * summaryRate) / 100);
    const taxWithExtra = round2(((baseForUniform + extraCharges) * summaryRate) / 100);
    if (
      Math.abs(taxWithExtra - docTax) < Math.abs(taxWithoutExtra - docTax)
      && Math.abs(taxWithExtra - docTax) <= Math.max(2, docTax * 0.02)
    ) {
      extraChargesTaxable = true;
    }
  }

  // Decide whether GST was specified per product row or only after subtotal (bill-level).
  const distinctNonZeroRates = new Set(items.map((it) => Number(it.gstRate) || 0).filter((r) => r > 0));
  const useBillMode = distinctNonZeroRates.size <= 1
    && (raw.hasPerItemGst === false || allMissingOrZeroRate || summaryRate === 0);
  const billGstRate = summaryRate !== null
    ? summaryRate
    : (distinctNonZeroRates.size === 1 ? [...distinctNonZeroRates][0] : 0);

  const cleanGst = String(raw.supplierGst || "").replace(/\s+/g, "").toUpperCase();
  const buyerGst = String(buyerContext.companyGst || "").replace(/\s+/g, "").toUpperCase();
  const supplierGst = (cleanGst && buyerGst && cleanGst === buyerGst && raw.sellerGst)
    ? String(raw.sellerGst).replace(/\s+/g, "").toUpperCase()
    : cleanGst;

  return {
    supplierName: String(raw.supplierName || "").trim(),
    supplierGst,
    billNumber: String(raw.billNumber || "").trim(),
    billDate: normalizeDate(raw.billDate),
    gstMode: useBillMode ? "bill" : "item",
    billGstRate,
    invoiceDiscount,
    extraCharges,
    extraChargesTaxable,
    roundOff: docRoundOff,
    printedSubtotal: taxBase || docSubtotal,
    printedTax: docTax,
    printedTotal: docTotal,
    items
  };
}

/**
 * Score extraction confidence (0-100) using both extracted fields and whether
 * the computed grand total reconciles with the printed bill total.
 */
export function calcExtractionConfidence(parsed, grandTotal) {
  if (!parsed) return 0;
  let score = 0;
  if (String(parsed.supplierName || "").trim()) score += 15;
  if (String(parsed.billNumber || "").trim()) score += 10;
  if (String(parsed.billDate || "").trim()) score += 10;
  if (String(parsed.supplierGst || "").trim()) score += 5;
  const items = Array.isArray(parsed.items) ? parsed.items : [];
  if (items.length > 0) {
    score += 10;
    const filled = items.reduce((acc, it) => {
      let hits = 0;
      if (it.name) hits++;
      if (Number(it.quantity) > 0) hits++;
      if (Number(it.purchasePrice) > 0) hits++;
      return acc + hits;
    }, 0);
    score += Math.round((filled / (items.length * 3)) * 20);
  }

  const printed = Number(parsed.printedTotal) || 0;
  const computed = Number(grandTotal) || 0;
  if (printed > 0) {
    const diff = Math.abs(computed - printed);
    if (diff <= 1) {
      score += 30;
    } else if (diff <= 10) {
      score = Math.min(80, score + 12);
    } else if (diff <= printed * 0.01) {
      score = Math.min(72, score + 5);
    } else {
      score = Math.min(60, score);
    }
  } else if (computed > 0) {
    score += 20;
  }

  return Math.max(0, Math.min(100, Math.round(score)));
}

function rateForAmount(amt, qty) {
  const exact = amt / qty;
  for (const factor of [100, 10000, 1000000]) {
    const rounded = Math.round(exact * factor) / factor;
    if (Math.abs(round2(qty * rounded) - amt) < 0.001) return rounded;
  }
  return exact;
}

/**
 * Compute the item field patch so `round2(max(0, qty * purchasePrice - discount)) === targetAmount`.
 * Keeps Rate fixed by adjusting flat discount when a discount exists and targetAmount <= gross;
 * otherwise adjusts Rate (with zero discount) so qty * rate equals targetAmount.
 */
export function patchItemForAmount(item, rawAmount) {
  const amt = Math.max(0, round2(Number(rawAmount) || 0));
  const qty = Number(item.quantity) || 0;
  const price = Number(item.purchasePrice) || 0;
  const gross = qty * price;
  const hasDisc = (Number(item.discount) || 0) > 0 || (Number(item.discountValue) || 0) > 0;

  if (qty <= 0) {
    return amt > 0
      ? { quantity: 1, purchasePrice: amt, discountMode: "flat", discountValue: 0, discount: 0 }
      : { purchasePrice: 0, discountMode: "flat", discountValue: 0, discount: 0 };
  }

  if (hasDisc && amt <= gross) {
    let disc = Math.max(0, round2(gross - amt));
    if (round2(gross - disc) !== amt) {
      disc = Math.max(0, Math.round((gross - amt) * 10000) / 10000);
    }
    return { discountMode: "flat", discountValue: disc, discount: disc };
  }

  return {
    purchasePrice: rateForAmount(amt, qty),
    discountMode: "flat",
    discountValue: 0,
    discount: 0
  };
}
