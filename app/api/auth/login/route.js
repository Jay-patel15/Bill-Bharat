import bcrypt from "bcryptjs";
import { z } from "zod";
import { fail, ok, readBody } from "@/lib/api";
import { getAuthSessionDays, setSessionCookie, signSession } from "@/lib/auth";
import { findOne, query } from "@/lib/db";

const Schema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

/** Public login hints for this local installation (name + email only, never secrets). */
export async function GET() {
  try {
    const users = await query(`SELECT name, email FROM users ORDER BY "createdAt" ASC LIMIT 5`);
    const sessionDays = await getAuthSessionDays();
    return ok({
      users: (users || []).map((u) => ({ name: u.name || "", email: u.email || "" })).filter((u) => u.email),
      sessionDays
    });
  } catch (e) {
    return fail(e.message, 500);
  }
}

export async function POST(req) {
  try {
    const body = await readBody(req);
    const parsed = Schema.safeParse(body);
    if (!parsed.success) return fail("Invalid email or password", 400);

    const { email, password } = parsed.data;
    const user = await findOne("users", { email: email.toLowerCase() });
    if (!user || !user.passwordHash) return fail("Invalid email or password", 401);

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return fail("Invalid email or password", 401);

    const days = await getAuthSessionDays();
    const token = await signSession({
      sub: user.id, email: user.email, name: user.name, role: user.role || "user"
    }, days);
    await setSessionCookie(token, days);
    return ok({ id: user.id, email: user.email, name: user.name });
  } catch (e) {
    console.error("Login error:", e);
    return fail(e.message, 500);
  }
}

