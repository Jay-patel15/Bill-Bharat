import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { findById, findOne, getSetting, insert, query } from "./db";
import {
  AUTH_SESSION_SETTING_KEY,
  DEFAULT_AUTH_SESSION_DAYS,
  isSessionExpiredForDays,
  parseAuthSessionDays,
  resolveDaysTtl,
  signSession,
  verifySession
} from "./auth-session";

export {
  AUTH_SESSION_SETTING_KEY,
  DEFAULT_AUTH_SESSION_DAYS,
  isSessionExpiredForDays,
  parseAuthSessionDays,
  signSession,
  verifySession
};

const COOKIE = process.env.SESSION_COOKIE_NAME?.trim() || "bb_session";
const MANUAL_LOGOUT_COOKIE = "bb_manual_logout";

export async function getAuthSessionDays() {
  try {
    const raw = await getSetting(AUTH_SESSION_SETTING_KEY);
    return parseAuthSessionDays(raw);
  } catch {
    return DEFAULT_AUTH_SESSION_DAYS;
  }
}

/** 16 chars from an alphabet without look-alikes, shown once as XXXX-XXXX-XXXX-XXXX. */
export function recoveryCode() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const raw = [...randomBytes(16)].map((b) => abc[b % abc.length]).join("");
  return raw.match(/.{4}/g).join("-");
}

export async function setSessionCookie(token, daysOrTtl = DEFAULT_AUTH_SESSION_DAYS) {
  if (!token || !token.trim()) return;
  const { days } = resolveDaysTtl(daysOrTtl);
  const secure = process.env.NODE_ENV === "production";
  cookies().set(COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * days
  });
  cookies().set(MANUAL_LOGOUT_COOKIE, "", {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
}

export async function clearManualLogoutCookie() {
  cookies().set(MANUAL_LOGOUT_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
}

export async function clearSessionCookie({ manual = false } = {}) {
  const secure = process.env.NODE_ENV === "production";
  cookies().set(COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, secure, sameSite: "lax" });
  if (manual) {
    // Session-scoped cookie so explicit Sign out stays on /login until login or browser restart.
    cookies().set(MANUAL_LOGOUT_COOKIE, "1", { path: "/", httpOnly: true, secure, sameSite: "lax" });
  } else {
    cookies().set(MANUAL_LOGOUT_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, secure, sameSite: "lax" });
  }
}

export async function getCurrentUser() {
  const authDays = await getAuthSessionDays();
  const token = cookies().get(COOKIE)?.value;
  if (token && token.trim()) {
    const payload = await verifySession(token);
    if (payload && payload.sub) {
      const expiredBySetting = isSessionExpiredForDays(payload, authDays);
      if (!expiredBySetting) {
        const dbUser = await findById("users", payload.sub);
        if (dbUser) {
          return {
            id: dbUser.id,
            email: dbUser.email,
            name: dbUser.name,
            role: dbUser.role || "user"
          };
        }
      }
    }
  }

  // When login prompt is turned off ("none"), auto-authenticate the local owner account unless manually signed out.
  if (authDays === "none" && cookies().get(MANUAL_LOGOUT_COOKIE)?.value !== "1") {
    const [owner] = await query(
      `SELECT id, email, name, role FROM users ORDER BY "createdAt" ASC LIMIT 1`
    );
    if (owner) {
      return {
        id: owner.id,
        email: owner.email,
        name: owner.name,
        role: owner.role || "user"
      };
    }
  }

  if (process.env.DEV_BYPASS_AUTH === "1") {
    let devUser = await findById("users", "dev-user-id");
    if (!devUser) {
      devUser = await findOne("users", { email: "dev@example.com" });
    }
    if (!devUser) {
      try {
        devUser = await insert("users", {
          id: "dev-user-id",
          email: "dev@example.com",
          name: "Developer Admin",
          role: "admin",
          passwordHash: "bypass"
        });
      } catch {
        devUser = await findOne("users", { email: "dev@example.com" });
      }
    }
    return {
      id: devUser ? devUser.id : "dev-user-id",
      email: devUser?.email || "dev@example.com",
      name: devUser?.name || "Developer Admin",
      role: devUser?.role || "admin"
    };
  }

  return null;
}

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) {
    const err = new Error("UNAUTHORIZED");
    err.status = 401;
    throw err;
  }
  return user;
}
