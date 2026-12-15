import { fail, ok, readBody, withUser } from "@/lib/api";
import {
  AUTH_SESSION_SETTING_KEY,
  clearManualLogoutCookie,
  getAuthSessionDays,
  setSessionCookie,
  signSession
} from "@/lib/auth";
import { setSetting } from "@/lib/db";

/** GET: { sessionDays } where sessionDays is "none" or positive integer days. */
export async function GET() {
  return withUser(async () => {
    try {
      return ok({ sessionDays: await getAuthSessionDays() });
    } catch (e) {
      return fail(e.message || "Failed to read login settings", 500);
    }
  });
}

/** PUT { sessionDays }: "none" (no login asked) or integer days 1..3650. */
export async function PUT(req) {
  return withUser(async (user) => {
    try {
      const raw = (await readBody(req))?.sessionDays;
      const str = String(raw ?? "").trim().toLowerCase();

      if (str === "none" || str === "off" || str === "0" || raw === false) {
        await setSetting(AUTH_SESSION_SETTING_KEY, "none");
        await clearManualLogoutCookie();
        return ok({
          sessionDays: "none",
          message: "Login prompt turned off. The app will open without asking to sign in."
        });
      }

      const days = Math.floor(Number(raw));
      if (!Number.isFinite(days) || days < 1 || days > 3650) {
        return fail("Enter 1 to 3650 days, or select None to turn login off", 400);
      }

      await setSetting(AUTH_SESSION_SETTING_KEY, String(days));
      // Refresh the active session so switching from "none" or tightening duration doesn't lock out immediately.
      const token = await signSession(
        { sub: user.id, email: user.email, name: user.name, role: user.role || "user" },
        days
      );
      await setSessionCookie(token, days);
      return ok({
        sessionDays: days,
        message: `Login will be asked every ${days} day${days === 1 ? "" : "s"}.`
      });
    } catch (e) {
      return fail(e.message || "Failed to update login settings", 500);
    }
  });
}
