import { fail, ok, withUser } from "@/lib/api";
import { assertCompanyAccess, findById, getCompanyIdFromRequest } from "@/lib/db";
import { parsePurchasePdf } from "@/services/ai/gemini_service";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req) {
  return withUser(async (user) => {
    try {
      const formData = await req.formData();
      const file = formData.get("file");
      if (!file || typeof file === "string") return fail("file required", 400);
      const buffer = Buffer.from(await file.arrayBuffer());
      if (buffer.length === 0) return fail("empty file", 400);
      if (buffer.length > 10 * 1024 * 1024) return fail("file too large (max 10MB)", 413);

      let buyerContext = {};
      const companyId = getCompanyIdFromRequest(req);
      if (companyId) {
        await assertCompanyAccess(user, companyId);
        const company = await findById("companies", companyId);
        if (company) buyerContext = { companyName: company.name, companyGst: company.gstNumber };
      }

      const parsed = await parsePurchasePdf(buffer, file.type || "application/pdf", buyerContext);
      return ok(parsed);
    } catch (e) {
      return fail(e.message || "Failed to read the document", e.status || 500);
    }
  });
}
