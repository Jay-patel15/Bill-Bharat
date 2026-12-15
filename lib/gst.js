/**
 * Indian GST utilities.
 *
 * Rules:
 *  - If supplier and recipient are in the same state -> CGST + SGST (split equally).
 *  - Otherwise (interstate) -> IGST (full rate).
 *  - Common slabs: 0, 5, 12, 18, 28.
 *  - State code is the 2-digit GSTIN prefix (e.g. 27 = Maharashtra, 29 = Karnataka).
 */

export const GST_SLABS = [0, 5, 12, 18, 28];

export const GST_UNITS = [
  "PCS", "NOS", "KG", "L", "MTR", "BOX", "SET", "SQFT", "SQM", "GMS",
  "TON", "BAG", "BTL", "PAC", "DOZ", "RFT", "JOB", "HRS", "CAN", "KLR"
];

export function isInterstate(supplierStateCode, recipientStateCode) {
  if (!supplierStateCode || !recipientStateCode) return false;
  return String(supplierStateCode).trim() !== String(recipientStateCode).trim();
}

export function gstStateFromGstin(gstin) {
  if (!gstin || gstin.length < 2) return "";
  return gstin.substring(0, 2);
}

/** GST features are on only when the company has a GSTIN. Without one, bills carry no GST. */
export function isGstCompany(company) {
  return Boolean(String(company?.gstNumber || "").trim());
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * Compute totals for a single line item.
 * @param {Object} item - { quantity, sellingPrice, gstRate, discount }
 * @param {boolean} interstate
 */
export function computeLine(item, interstate) {
  const qty = Number(item.quantity) || 0;
  const price = Number(item.sellingPrice ?? item.price) || 0;
  const discount = Number(item.discount) || 0;
  const rate = Number(item.gstRate) || 0;

  const gross = qty * price;
  const hasExplicitAmount = item.lineAmount !== undefined && item.lineAmount !== null && item.lineAmount !== "";
  const taxable = hasExplicitAmount
    ? Math.max(0, Number(item.lineAmount) || 0)
    : Math.max(0, gross - discount);
  const taxAmt = (taxable * rate) / 100;

  let cgst = 0, sgst = 0, igst = 0;
  if (interstate) {
    igst = taxAmt;
  } else {
    cgst = taxAmt / 2;
    sgst = taxAmt / 2;
  }
  const total = taxable + taxAmt;
  return {
    ...item,
    quantity: qty,
    sellingPrice: price,
    gstRate: rate,
    discount,
    taxable: round2(taxable),
    cgst: round2(cgst),
    sgst: round2(sgst),
    igst: round2(igst),
    total: round2(total)
  };
}

/**
 * Compute totals for an invoice.
 * @param {Object} opts
 * @param {Array} opts.items
 * @param {string} opts.supplierStateCode
 * @param {string} opts.recipientStateCode
 * @param {number} [opts.invoiceDiscount] flat discount on top of line discounts
 * @param {boolean} [opts.roundToRupee] round the grand total to whole rupees (sales); the difference is roundOff
 */
export function computeInvoice({ items, supplierStateCode, recipientStateCode, invoiceDiscount = 0, roundToRupee = false, taxOverride = null, roundOffOverride = null }) {
  const interstate = isInterstate(supplierStateCode, recipientStateCode);
  const gross = items.reduce((s, it) => s + computeLine(it, interstate).taxable, 0);

  // An invoice discount shown on the bill lowers the taxable value (CGST Act s.15(3)(a)),
  // so spread it over the lines by their share before tax; the last line takes the rounding rest.
  const discount = Math.min(round2(invoiceDiscount || 0), round2(gross));
  let left = discount;
  const computedItems = items.map((it, i) => {
    const base = computeLine(it, interstate);
    const share = i === items.length - 1 ? left : round2(gross ? (discount * base.taxable) / gross : 0);
    left = round2(left - share);
    if (!share) return base;
    const line = computeLine({
      ...it,
      lineAmount: it.lineAmount !== undefined && it.lineAmount !== null && it.lineAmount !== ""
        ? Math.max(0, base.taxable - share)
        : undefined,
      discount: (Number(it.discount) || 0) + share
    }, interstate);
    return { ...line, discount: Number(it.discount) || 0, lineAmount: it.lineAmount, invoiceDiscountShare: share };
  });

  let subtotal = 0, cgst = 0, sgst = 0, igst = 0;
  for (const it of computedItems) {
    subtotal += it.taxable;
    cgst += it.cgst;
    sgst += it.sgst;
    igst += it.igst;
  }
  // Printed bill tax/round-off win over per-line rounding when supplied (AI purchase review).
  const tax = {
    cgst: taxOverride?.cgst != null ? round2(taxOverride.cgst) : round2(cgst),
    sgst: taxOverride?.sgst != null ? round2(taxOverride.sgst) : round2(sgst),
    igst: taxOverride?.igst != null ? round2(taxOverride.igst) : round2(igst)
  };
  const grandBeforeRound = round2(subtotal) + tax.cgst + tax.sgst + tax.igst;
  const roundOff = roundOffOverride != null
    ? round2(roundOffOverride)
    : round2((roundToRupee ? Math.round(grandBeforeRound) : grandBeforeRound) - grandBeforeRound);
  const grandTotal = round2(grandBeforeRound + roundOff);

  return {
    interstate,
    items: computedItems,
    gross: round2(gross),
    subtotal: round2(subtotal),
    cgst: tax.cgst,
    sgst: tax.sgst,
    igst: tax.igst,
    invoiceDiscount: discount,
    roundOff,
    grandTotal
  };
}

/**
 * Convert a number to Indian-style words (used in invoices).
 */
export function numberToWords(num) {
  num = Math.round(Number(num) || 0);
  if (num === 0) return "Zero Rupees Only";
  const a = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen"
  ];
  const b = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  function inWords(n) {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? "-" + a[n % 10] : "");
    if (n < 1000) return a[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + inWords(n % 100) : "");
    return "";
  }
  let n = num;
  let parts = [];
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  const rest = n;
  if (crore) parts.push(inWords(crore) + " Crore");
  if (lakh) parts.push(inWords(lakh) + " Lakh");
  if (thousand) parts.push(inWords(thousand) + " Thousand");
  if (rest) parts.push(inWords(rest));
  return parts.join(" ") + " Rupees Only";
}
