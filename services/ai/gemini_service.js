/**
 * services/ai/gemini_service.js — the only code in BillBharat that talks to
 * the internet, and only when the user asks it to read a bill.
 *
 * - The Gemini API key is entered by the user in Settings and stored in the
 *   local database encrypted (AES-256-GCM) with this install's own secret,
 *   so a copied backup file does not expose it.
 * - No key or no internet: callers get a clear AiUnavailable error and the
 *   manual entry screens keep working.
 */
import crypto from "node:crypto";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { getSetting, setSetting, deleteSetting } from "@/lib/db";
import { reconcileExtractedPurchase } from "@/lib/purchase-ocr";

// Free-tier Gemini models only; env override (GEMINI_MODEL) always wins.
const FREE_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"];
const MODEL_CHAIN = [...new Set([process.env.GEMINI_MODEL?.trim(), ...FREE_MODELS].filter(Boolean))];
const SETTING = "gemini_api_key";
const TIMEOUT_MS = 45000;

export class AiUnavailable extends Error {
  constructor(message) { super(message); this.status = 503; }
}

// --- key storage -----------------------------------------------------------

function vaultKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret?.trim()) throw new Error("JWT_SECRET not set");
  return crypto.createHash("sha256").update(`gemini-key:${secret}`).digest();
}

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", vaultKey(), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64")}`;
}

function open(sealed) {
  if (!sealed?.startsWith("v1:")) return ""; // plain value from an older build: ask again
  try {
    const raw = Buffer.from(sealed.slice(3), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", vaultKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return ""; // restored on another machine: the key must be entered again
  }
}

export async function getApiKey() {
  return open(await getSetting(SETTING)) || process.env.GEMINI_API_KEY?.trim() || "";
}

export async function saveApiKey(key) {
  await setSetting(SETTING, seal(key.trim()));
}

export async function clearApiKey() {
  await deleteSetting(SETTING);
}

// --- calls -----------------------------------------------------------------

const EXTRACTION_PROMPT = `You are an expert accountant at parsing Indian GST purchase tax invoices. Read the supplied document carefully and return ONLY valid minified JSON matching this schema (no commentary, no markdown):

{
  "supplierName": string,
  "supplierGst": string,
  "billNumber": string,
  "billDate": "YYYY-MM-DD",
  "taxIncludedInRate": boolean,
  "hasPerItemGst": boolean,
  "summaryGstRate": number | null,
  "cgstRate": number,
  "sgstRate": number,
  "igstRate": number,
  "invoiceDiscount": number,
  "extraCharges": number,
  "taxableValue": number,
  "roundOff": number,
  "subtotal": number,
  "cgst": number,
  "sgst": number,
  "igst": number,
  "total": number,
  "items": [
    {
      "name": string,
      "hsnCode": string,
      "quantity": number,
      "unit": string,
      "purchasePrice": number,
      "discountPercent": number,
      "discountAmount": number,
      "lineAmount": number,
      "gstRate": number | null
    }
  ]
}

Rules:
- Seller vs Buyer: Extract the SELLER / SUPPLIER (issuer of the invoice) in supplierName and supplierGst — NEVER the buyer/receiver.
- Numbers: Strip commas and currency symbols (e.g. "9,315.20" -> 9315.2). Preserve signs on roundOff (e.g. "(-) 0.39" or "-0.39" -> -0.39).
- Exact summary tax & roundOff: Copy the EXACT printed rupee amounts for cgst, sgst, igst, roundOff, subtotal, and total from the invoice tax/totals section (do not recalculate or round them). If the bill prints "Total Tax" or combined GST without CGST/SGST split, split equally into cgst/sgst unless IGST is shown.
- Discounts: Check the column header! If the header says "Disc%", "Dis%", or has "%", put the percentage in discountPercent (e.g. 59 for 59.00%) and 0 in discountAmount. Only put flat rupee discounts in discountAmount.
- If there is a bill-level discount deducted AFTER the item subtotal (before GST), put it in invoiceDiscount and put the resulting post-discount taxable value in taxableValue.
- extraCharges: Total of any transport charges, freight charges, cartage, delivery charges, packing, forwarding, courier, or loading/unloading charges added on the bill outside the product items (0 if none). Do NOT duplicate these inside items[].
- lineAmount: Extract the EXACT printed net amount shown at the right end of each item row as printed, even if Qty * Rate does not equal it exactly.
- purchasePrice: The unit rate shown for each item row (before tax unless taxIncludedInRate is true).
- GST rates & hasPerItemGst: Set "hasPerItemGst": true ONLY when the item table has a GST% / Tax% column beside each product, and put each row's exact GST% in gstRate (0, 3, 5, 12, 18, 28 — no % sign). When item rows do NOT have a GST% column (GST is only printed after Subtotal), set "hasPerItemGst": false, set every row's gstRate to null, and fill the summary tax rates (e.g. CGST @ 9% + SGST @ 9% -> cgstRate: 9, sgstRate: 9, summaryGstRate: 18; CGST @ 2.5% + SGST @ 2.5% -> cgstRate: 2.5, sgstRate: 2.5, summaryGstRate: 5; IGST @ 12% -> igstRate: 12, summaryGstRate: 12; no tax -> summaryGstRate: 0). If CGST/SGST/IGST rupee amounts are > 0, NEVER set summaryGstRate to 0; use null if no percentage text is printed. NEVER guess 18 when no tax or a different slab is shown.
- Dates: Convert dates (DD/MM/YYYY, DD-MMM-YYYY, etc.) to ISO YYYY-MM-DD.
- Missing values: "" for strings, 0 for numeric amounts, null for missing gstRate/summaryGstRate, [] for empty arrays. Do not invent data.`;

async function generateWithModel(modelName, parts, key) {
  const model = new GoogleGenerativeAI(key).getGenerativeModel({
    model: modelName,
    generationConfig: { responseMimeType: "application/json", temperature: 0 }
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AiUnavailable("Gemini did not answer in time. Check the internet connection, or enter the bill by hand.")), TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([model.generateContent(parts), timeout]);
    return result.response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function generate(parts, apiKey) {
  const key = apiKey || (await getApiKey());
  if (!key) throw new AiUnavailable("AI bill reading is off. Add your Gemini API key in Settings → Gemini AI OCR, or enter the bill by hand.");

  let lastErr;
  for (const modelName of MODEL_CHAIN) {
    try {
      return await generateWithModel(modelName, parts, key);
    } catch (e) {
      lastErr = e;
      const msg = e?.message || "";
      if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/.test(msg)) {
        throw new AiUnavailable("No internet connection. AI reading needs internet; manual entry works offline.");
      }
      if (/API_KEY_INVALID|API key not valid/.test(msg)) {
        throw new AiUnavailable("The Gemini API key was rejected. Check it in Settings → Gemini AI OCR.");
      }
      // Try next free model on model-unavailable (404), quota (429), overload (503), or timeout.
      const retryable = e instanceof AiUnavailable
        || /404|not found|is not supported|429|quota|RESOURCE_EXHAUSTED|503|overloaded|500/i.test(msg);
      if (!retryable) throw e;
    }
  }
  throw lastErr || new AiUnavailable("Gemini could not process the document right now.");
}

async function readDocument(prompt, fileBuffer, mimeType) {
  const text = await generate([
    { text: prompt },
    { inlineData: { mimeType: mimeType || "application/pdf", data: fileBuffer.toString("base64") } }
  ]);
  return safeParseJson(text);
}

/** Purchase bill → normalized, math-reconciled fields for review. Nothing is posted until the user saves. */
export async function parsePurchasePdf(buf, mimeType, buyerContext = {}) {
  const buyerNote = (buyerContext.companyName || buyerContext.companyGst)
    ? `\n\nContext: The BUYER receiving this invoice is "${buyerContext.companyName || ""}"${buyerContext.companyGst ? ` (GSTIN: ${buyerContext.companyGst})` : ""}. Extract the OTHER party (Seller/Vendor) as supplierName and supplierGst.`
    : "";
  const raw = await readDocument(EXTRACTION_PROMPT + buyerNote, buf, mimeType);
  return reconcileExtractedPurchase(raw, buyerContext);
}

/** Cheap round trip to prove a key works. */
export async function testApiKey(key) {
  return (await generate([{ text: "Reply with only: OK" }], key)).slice(0, 50);
}

function safeParseJson(text) {
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch {}
  }
  throw new Error("AI returned non-JSON response");
}
