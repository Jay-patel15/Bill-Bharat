// Self-check for AI purchase invoice math, Disc% vs flat Disc, and GST slab reconciliation.
// Run: node scripts/test-purchase-ocr.mjs
import assert from "node:assert/strict";
import { calcExtractionConfidence, patchItemForAmount, reconcileExtractedPurchase } from "../lib/purchase-ocr.js";
import { computeInvoice } from "../lib/gst.js";

// 1. User's 6-line invoice with DISC% 59.00, SGST @ 9% + CGST @ 9%, Round Off 0.18 -> Total 59,107.00.
const metalBoxRaw = {
  supplierName: "Sample Electricals",
  supplierGst: "27AKSPP6664K3Z4",
  billNumber: "INV/26-27/001",
  billDate: "07/12/2026",
  cgstRate: 9,
  sgstRate: 9,
  subtotal: "50,090.52",
  cgst: "4,508.15",
  sgst: "4,508.15",
  igst: 0,
  roundOff: "0.18",
  total: "59,107.00",
  items: [
    { name: "8 MODULE (H) CONCEALED METAL BOX", hsnCode: "85389000", quantity: 80, unit: "NOS", purchasePrice: 284, discountPercent: 59, discountAmount: 0, lineAmount: "9,315.20", gstRate: null },
    { name: "6 MODULE CONCEALED METAL BOX", hsnCode: "85389000", quantity: 120, unit: "NOS", purchasePrice: 226, discountPercent: 59, discountAmount: 0, lineAmount: "11,119.20", gstRate: null },
    { name: "4 MODULE CONCEALED METAL BOX", hsnCode: "85389000", quantity: 32, unit: "NOS", purchasePrice: 142, discountPercent: 59, discountAmount: 0, lineAmount: "1,863.04", gstRate: null },
    { name: "3 MODULE CONCEALED METAL BOX", hsnCode: "85389000", quantity: 112, unit: "NOS", purchasePrice: 118, discountPercent: 59, discountAmount: 0, lineAmount: "5,418.56", gstRate: null },
    { name: "1-2 MODULE CONCEALED METAL BOX", hsnCode: "85389000", quantity: 46, unit: "NOS", purchasePrice: 90, discountPercent: 59, discountAmount: 0, lineAmount: "1,697.40", gstRate: null },
    { name: "12 MODULE CONCEALED METAL BOX", hsnCode: "85389000", quantity: 128, unit: "NOS", purchasePrice: 394, discountPercent: 59, discountAmount: 0, lineAmount: "20,677.12", gstRate: null }
  ]
};

const rec = reconcileExtractedPurchase(metalBoxRaw);
assert.equal(rec.billDate, "2026-12-07");
assert.equal(rec.gstMode, "bill", "summary-only GST puts OCR into bill-level GST mode");
assert.equal(rec.billGstRate, 18);
assert.equal(rec.items[0].discountMode, "percent");
assert.equal(rec.items[0].discountValue, 59);
assert.equal(rec.items[0].discount, 13404.8);
assert.equal(rec.items[0].gstRate, 18);

const invCalc = computeInvoice({
  items: rec.items.map((i) => ({ ...i, sellingPrice: i.purchasePrice })),
  supplierStateCode: "27",
  recipientStateCode: "27",
  roundToRupee: true
});
assert.equal(invCalc.subtotal, 50090.52);
assert.equal(invCalc.cgst, 4508.15);
assert.equal(invCalc.sgst, 4508.15);
assert.equal(invCalc.roundOff, 0.18);
assert.equal(invCalc.grandTotal, 59107);

// 2. Ambiguous discount field (model put 59 into `discount` instead of `discountPercent` and 0 in `gstRate`).
const ambigRaw = {
  subtotal: 50090.52,
  cgst: 4508.15,
  sgst: 4508.15,
  total: 59107,
  items: metalBoxRaw.items.map((it) => ({
    name: it.name, quantity: it.quantity, purchasePrice: it.purchasePrice,
    discount: 59, lineAmount: it.lineAmount, gstRate: 0
  }))
};
const ambigRec = reconcileExtractedPurchase(ambigRaw);
assert.equal(ambigRec.items[0].discountMode, "percent");
assert.equal(ambigRec.items[0].discount, 13404.8);
assert.equal(ambigRec.items[0].gstRate, 18);

// 3. Zero-GST bill must stay 0%, never forced to 18%.
const zeroTaxRec = reconcileExtractedPurchase({
  billDate: "15-Dec-2026",
  subtotal: 1000,
  cgst: 0,
  sgst: 0,
  igst: 0,
  total: 1000,
  items: [{ name: "Exempt goods", quantity: 10, purchasePrice: 100, lineAmount: 1000, gstRate: 0 }]
});
assert.equal(zeroTaxRec.billDate, "2026-12-15");
assert.equal(zeroTaxRec.items[0].gstRate, 0);

// 4. 5% and 12% GST bills (including half-rate guard: CGST 6% + SGST 6% where model wrote 6 on row).
const slab12Rec = reconcileExtractedPurchase({
  subtotal: 1000,
  cgstRate: 6,
  sgstRate: 6,
  cgst: 60,
  sgst: 60,
  total: 1120,
  items: [{ name: "LED Panel", quantity: 2, purchasePrice: 500, discountAmount: 0, lineAmount: 1000, gstRate: 6 }]
});
assert.equal(slab12Rec.items[0].gstRate, 12);

const slab5Rec = reconcileExtractedPurchase({
  subtotal: 2000,
  cgst: 50,
  sgst: 50,
  total: 2100,
  items: [{ name: "Cable Ties", quantity: 20, purchasePrice: 110, discountAmount: 200, lineAmount: 2000, gstRate: null }]
});
assert.equal(slab5Rec.items[0].gstRate, 5);
assert.equal(slab5Rec.items[0].discountMode, "flat");
assert.equal(slab5Rec.items[0].discount, 200);

// 5. GST added after subtotal with bill-level discount & tax-inclusive row Amount:
const postSubDiscount = reconcileExtractedPurchase({
  subtotal: 10000,
  invoiceDiscount: 1000,
  taxableValue: 9000,
  cgst: 810,
  sgst: 810,
  total: 10620,
  items: [{ name: "Switchgear", quantity: 10, purchasePrice: 1000, lineAmount: 10000, gstRate: null }]
});
assert.equal(postSubDiscount.items[0].gstRate, 18);
assert.equal(postSubDiscount.invoiceDiscount, 1000);
const postDiscComputed = computeInvoice({
  items: postSubDiscount.items.map((it) => ({ ...it, sellingPrice: it.purchasePrice })),
  supplierStateCode: "27",
  recipientStateCode: "27",
  invoiceDiscount: postSubDiscount.invoiceDiscount
});
assert.equal(postDiscComputed.subtotal, 9000);
assert.equal(postDiscComputed.cgst, 810);
assert.equal(postDiscComputed.sgst, 810);
assert.equal(postDiscComputed.grandTotal, 10620);

// 6. Direct line amount edit (with existing discount & without discount):
const box6 = rec.items[5]; // qty 128, rate 394, disc 59% -> 20677.12
const editedDiscPatch = patchItemForAmount(box6, 20677.00);
const box6AfterDiscEdit = { ...box6, ...editedDiscPatch };
assert.equal(box6AfterDiscEdit.purchasePrice, 394);
assert.equal(
  computeInvoice({
    items: [{ ...box6AfterDiscEdit, sellingPrice: box6AfterDiscEdit.purchasePrice }],
    supplierStateCode: "27",
    recipientStateCode: "27"
  }).items[0].taxable,
  20677
);

const noDiscItem = { quantity: 128, purchasePrice: 161.54, discount: 0, discountValue: 0, discountMode: "flat", gstRate: 18 };
const editedRatePatch = patchItemForAmount(noDiscItem, 20677.10);
const noDiscAfterEdit = { ...noDiscItem, ...editedRatePatch };
assert.equal(noDiscAfterEdit.discount, 0);
assert.equal(noDiscAfterEdit.purchasePrice, 161.54, "amount edit must not change Rate");
assert.equal(box6AfterDiscEdit.discount, box6.discount, "amount edit must not change Discount");
assert.equal(
  computeInvoice({
    items: [{ ...noDiscAfterEdit, sellingPrice: noDiscAfterEdit.purchasePrice }],
    supplierStateCode: "27",
    recipientStateCode: "27"
  }).items[0].taxable,
  20677.10
);

// 7. Summary GST with summaryGstRate: 0 must NOT erase real CGST/SGST tax, and Transport/Freight stays in extraCharges:
const freightBill = reconcileExtractedPurchase({
  supplierName: "Transport Vendor",
  supplierGst: "27AAAAA0000A1Z5",
  billNumber: "B-101",
  billDate: "2026-12-15",
  hasPerItemGst: false,
  summaryGstRate: 0,
  subtotal: 733299.71,
  cgst: 65996.97,
  sgst: 65996.97,
  total: 867677,
  items: [
    { name: "Main Equipment", quantity: 1, purchasePrice: 733299.71, lineAmount: 733299.71, gstRate: null },
    { name: "Transport Charges", quantity: 1, purchasePrice: 2383, lineAmount: 2383, gstRate: null }
  ]
});
assert.equal(freightBill.billGstRate, 18);
assert.equal(freightBill.extraCharges, 2383);
assert.equal(freightBill.extraChargesTaxable, false);
assert.equal(freightBill.items.length, 1);

// 8. Confidence drops below 100% when computed grand total does not match printedTotal:
assert.ok(calcExtractionConfidence(freightBill, 865294) < 75);
assert.ok(calcExtractionConfidence(freightBill, 735681) <= 60);
assert.equal(calcExtractionConfidence(freightBill, 867677), 100);

// 9. Exact printed tax + round-off override: totals match the bill exactly, confidence 100 (not capped at 60).
const exactCalc = computeInvoice({
  items: rec.items.map((i) => ({ ...i, sellingPrice: i.purchasePrice })),
  supplierStateCode: "27",
  recipientStateCode: "27",
  taxOverride: { cgst: rec.printedCgst, sgst: rec.printedSgst, igst: rec.printedIgst },
  roundOffOverride: rec.roundOff
});
assert.equal(exactCalc.cgst, 4508.15);
assert.equal(exactCalc.sgst, 4508.15);
assert.equal(exactCalc.grandTotal, 59107);
assert.equal(calcExtractionConfidence(rec, exactCalc.grandTotal), 100);

console.log("purchase ocr: all checks passed");
