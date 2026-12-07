// Self-check for the bill PDF: notes printed, Valid till only on quotations, terms with a heading and bullets.
// Run: node scripts/test-invoice-pdf.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { computeInvoice } from "../lib/gst.js";

// lib/pdf.js imports "./gst" without an extension, so load it through jiti (Next's resolver).
const jiti = createRequire(import.meta.url)("jiti")(import.meta.url);
const { generateInvoicePdf } = jiti("../lib/pdf.js");

const company = {
  name: "PDF Check Co", stateCode: "27", gstNumber: "27AAAAA0000A1Z5", address: "1 Road", city: "Pune",
  bankName: "Bank", bankAccountNo: "123", bankIfsc: "BANK0000001",
  termsAndConditions: "Payment within 30 days\n2. Goods once sold will not be taken back\nDelivery is ex-works and the buyer bears the freight charges for the entire consignment"
};
const customer = { name: "Buyer", stateCode: "27", gstNumber: "27BBBBB0000B1Z5" };
const c = computeInvoice({
  items: [{ name: "Cable", description: "D-Link Cat-6 Cable\n40*250-10000", quantity: 2, sellingPrice: 100, gstRate: 18, unit: "MTR", hsnCode: "8544" }],
  supplierStateCode: "27", recipientStateCode: "27", invoiceDiscount: 0, roundToRupee: true
});

function render(title, metadata, partyKind = "customer") {
  const pdf = generateInvoicePdf({
    company, customer, partyKind, title, output: "buffer",
    invoice: {
      invoiceNumber: title === "PURCHASE ORDER" ? "PO/1" : "QT/1", invoiceDate: "2026-11-27", dueDate: null, items: c.items,
      subtotal: c.subtotal, cgst: c.cgst, sgst: c.sgst, igst: c.igst, invoiceDiscount: 0, grandTotal: c.grandTotal,
      notes: "Prices valid for 15 days", metadata
    }
  });
  assert.ok(Buffer.isBuffer(pdf), "PDF is a buffer");
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  return pdf.toString("latin1");
}

// Quotation: notes, valid till, terms heading, bullets, and product description all print.
const quote = render("QUOTATION", { validTill: "2026-12-31" });
assert.ok(quote.includes("D-Link Cat-6 Cable"), "product description printed");
assert.ok(quote.includes("40*250-10000"), "multi-line product description printed");
assert.ok(quote.includes("Prices valid for 15 days"), "notes are printed");
assert.ok(quote.includes("This quotation is valid till 31/12/2026"), "valid till is printed as a note on a quotation");
assert.ok(quote.includes("Prices are subject to change with market prices."), "market price note printed on a quotation");
assert.ok(quote.includes("TERMS AND CONDITIONS"), "terms have a heading");
assert.ok(quote.includes("Payment within 30 days"), "first term printed");
assert.ok(quote.includes("Goods once sold will not be taken back"), "numbered term printed without its number");
assert.ok(!quote.includes("2. Goods once sold"), "term numbering removed");

// Tax invoice: valid till is never printed, even when the form saved one.
const invoice = render("TAX INVOICE", { validTill: "2026-12-31" });
assert.ok(!invoice.includes("valid till"), "valid till is not printed on a tax invoice");
assert.ok(invoice.includes("Prices valid for 15 days"), "notes are printed on a tax invoice too");
assert.ok(!invoice.includes("Prices are subject to change"), "market price note is quotation-only");

// Purchase Order: receiver is supplier, ship to is project address, no rates or amounts printed.
const po = render("PURCHASE ORDER", {
  consigneeSameAsBuyer: false,
  consigneeName: "Skyline Residency Site",
  consigneeAddress: "Plot 45, Baner, Pune"
}, "supplier");
assert.ok(po.includes("Name Of Receiver \\(Supplier\\)"), "PO receiver heading shows supplier");
assert.ok(po.includes("Ship To \\(Project Address\\)"), "PO ship to heading shows project address");
assert.ok(po.includes("Skyline Residency Site"), "PO ship to project name printed");
assert.ok(po.includes("Plot 45, Baner, Pune"), "PO ship to project address printed");
assert.ok(po.includes("P.O. No."), "PO label printed");
assert.ok(po.includes("Total Quantity"), "PO prints Total Quantity");
assert.ok(!po.includes("ZERO ONLY"), "PO has no rupee amount in words");
assert.ok(!po.includes("RATE"), "PO has no RATE column");
assert.ok(!po.includes("AMOUNT"), "PO has no AMOUNT column");

// Purchase Order with empty Ship To: must not fall back to default company details or print Unregistered in Ship To.
const poBlankShipTo = render("PURCHASE ORDER", { consigneeSameAsBuyer: false });
assert.ok(poBlankShipTo.includes("Ship To \\(Project Address\\)"), "PO with empty Ship To still renders heading");
assert.ok(!poBlankShipTo.includes("27ABCDE1234F1Z5"), "PO with empty Ship To does not fall back to company GSTIN");
assert.ok(!poBlankShipTo.includes("Unregistered"), "PO with empty Ship To does not print Unregistered");

// Delivery Challan from Invoice / PO prints Challan No., source reference document, and no rates/amounts.
const dcFromInv = render("DELIVERY CHALLAN", { sourceDocNumber: "INV/26-27/0007", sourceDocDate: "2026-12-07" });
assert.ok(dcFromInv.includes("Challan No."), "DC prints Challan No.");
assert.ok(dcFromInv.includes("INV/26-27/0007"), "DC prints referenced Invoice / PI / PO number");
assert.ok(dcFromInv.includes("Total Quantity"), "DC prints Total Quantity");
assert.ok(!dcFromInv.includes("RATE"), "DC has no RATE column");
assert.ok(!dcFromInv.includes("AMOUNT"), "DC has no AMOUNT column");
assert.ok(!dcFromInv.includes("ZERO ONLY"), "DC has no rupee amount in words");

console.log("invoice pdf: all checks passed");
