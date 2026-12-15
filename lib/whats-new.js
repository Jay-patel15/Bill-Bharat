/**
 * "Thanks for updating" popup: what each release added.
 * Add an entry for every release. A version without an entry still gets the thank-you, with a generic line.
 * The rule for when to show it is whatsNewState(); it is a pure function so it can be tested.
 */
export const WHATS_NEW = {
  "1.0.12": [
    "AI Purchase Reader fix: scanned bills now use the exact CGST/SGST/IGST and Round Off amounts printed on the bill as editable fields, so totals match the bill and Confidence % reaches 100% when they reconcile — even when your company GSTIN is set in Settings.",
    "Rate and Amount are now independent in the AI reader review: editing Amount (₹) no longer changes the Rate or Discount, and editing Rate/Qty/Discount no longer overwrites the printed amount."
  ],
  "1.0.11": [
    "AI Purchase Reader accuracy: properly reconciles Disc%, summary GST added after subtotal (without forcing 18% onto each product), bill-level discounts, editable Transport / Freight Charges (with taxable toggle), mismatch-aware Confidence %, and direct Amount (₹) editing per item.",
    "Login improvements: show/hide password eye toggle, clickable suggested account chips on the login screen, and a Login & session duration selector in Settings (pick how many days before login is asked again, or None to open without asking).",
    "Settings redesigned into a clean Bento box layout with live status pills across Company, Security, AI, Inventory, and Backups."
  ],
  "1.0.10": [
    "Purchase Order edit fix: editing a Purchase Order now always auto-shows the saved supplier name (and migrates any older customer-linked POs to suppliers), eliminates the brief Tax Invoice rate/amount flash while loading, and saves without asking you to select a supplier."
  ],
  "1.0.9": [
    "Quotations are now customer-only again (the Suppliers list is hidden on Quotations).",
    "Purchase Order Ship To (Project Address): choose from saved customers (+ Add new customer), click Company details, or type manually — empty fields no longer fall back to company defaults.",
    "Make Delivery Challan from Tax Invoice, Proforma Invoice (PI), or Purchase Order (PO): click Make Challan to select only the items delivered, adjust quantities with remaining-qty tracking, and save with no rates, amounts, or Paid/Unpaid status."
  ],
  "1.0.8": [
    "Suppliers directory: add and edit suppliers directly under Purchases (+ New supplier) or with Alt+C without recording a bill first.",
    "Purchase Orders: addressed to a Supplier with a Project Ship-To address and no rates, amounts, or Paid/Unpaid status.",
    "Only Tax Invoices count in sales totals, customer billing cards, sales reports, and Excel sales exports.",
    "Product descriptions: add an optional multi-line description in Inventory (auto-fills on invoices, quotations, and POs, or type manually) printed under each item name on PDFs.",
    "Number inputs: you can now erase 0 completely and edit any numeric field freely."
  ],
  "1.0.7": [
    "Quotations: track Draft, Sent, Accepted and Converted; edit them; convert one to an invoice in a click. Quotations do not affect stock, payments or sales totals.",
    "Quotations print a valid-till note and a market-price note. Each quotation has its own template, with a preview before you save.",
    "Import products or product names from a CSV file. Delete an invoice or quotation from its page.",
    "Shortcuts: F7 new customer, F6 new item, F4 AI purchase reader."
  ],
  "1.0.6": [
    "WhatsApp from the desktop app now sends the invoice PDF with the message. The PDF is copied so you can paste it into the chat with Ctrl+V, and its folder opens so you can drag it in too.",
    "After every update, a short thank-you message lists what the new version added."
  ],
  "1.0.5": [
    "Lump-sum payments: one amount from a customer or to a supplier settles the oldest bills first. You see the split before you save.",
    "Print preview with Print and Save as, for invoices and statements.",
    "Low stock alert default in Settings; items without their own threshold use it.",
    "A menu for phones and small tablets, and layout fixes for narrow screens."
  ]
};

/** True when version a is higher than version b (both "x.y.z"). */
export function isNewer(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * current:      the version running now
 * seen:         the version the popup was last dismissed for (null if never)
 * hasCompanies: whether there are books already (an update), or this is a new install
 * Returns { show, markSeen }. markSeen writes `current` so the popup does not come back.
 */
export function whatsNewState({ current, seen, hasCompanies }) {
  if (!current) return { show: false, markSeen: false };
  if (seen === current) return { show: false, markSeen: false };
  // New install: nothing to update from, so never greet with the popup.
  if (!seen && !hasCompanies) return { show: false, markSeen: true };
  // A downgrade or an older build: do not show, but remember this version.
  if (seen && !isNewer(current, seen)) return { show: false, markSeen: true };
  return { show: true, markSeen: false };
}
