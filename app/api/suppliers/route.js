import { fail, ok, readBody, withUser } from "@/lib/api";
import { assertCompanyAccess, getCompanyIdFromRequest, findWhere, insert } from "@/lib/db";
import { supplierSchema } from "@/lib/validations";

export async function GET(req) {
  return withUser(async (user) => {
    try {
      const companyId = getCompanyIdFromRequest(req);
      await assertCompanyAccess(user, companyId);
      const list = await findWhere("suppliers", { companyId });
      list.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      return ok(list);
    } catch (e) {
      return fail(e.message, e.status || 500);
    }
  });
}

export async function POST(req) {
  return withUser(async (user) => {
    try {
      const body = await readBody(req);
      const companyId = body.companyId || getCompanyIdFromRequest(req);
      await assertCompanyAccess(user, companyId);

      const payload = { ...body, companyId };
      const parse = supplierSchema.safeParse(payload);
      if (!parse.success) {
        return fail(parse.error.errors[0]?.message || "Invalid payload", 400);
      }

      const existing = (await findWhere("suppliers", { companyId }))
        .find((s) => String(s.name || "").trim().toLowerCase() === parse.data.name.toLowerCase());
      if (existing) {
        return fail("A supplier with this name already exists", 409);
      }

      const created = await insert("suppliers", parse.data);
      return ok(created);
    } catch (e) {
      return fail(e.message, e.status || 500);
    }
  });
}
