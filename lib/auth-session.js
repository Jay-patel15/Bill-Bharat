import { SignJWT, jwtVerify } from "jose";

const ALG = "HS256";

export const AUTH_SESSION_SETTING_KEY = "auth_session_days";
export const DEFAULT_AUTH_SESSION_DAYS = 7;

function getKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret?.trim()) throw new Error("JWT_SECRET not set");
  return new TextEncoder().encode(secret);
}

/** Parse stored auth session setting: "none" (no login prompt) or integer days (1..3650). */
export function parseAuthSessionDays(raw) {
  if (raw === null || raw === undefined || raw === "") return DEFAULT_AUTH_SESSION_DAYS;
  const s = String(raw).trim().toLowerCase();
  if (s === "none" || s === "off" || s === "0" || s === "false") return "none";
  const n = Math.floor(Number(s));
  if (Number.isFinite(n) && n >= 1 && n <= 3650) return n;
  return DEFAULT_AUTH_SESSION_DAYS;
}

export function resolveDaysTtl(daysOrTtl = DEFAULT_AUTH_SESSION_DAYS) {
  if (typeof daysOrTtl === "string" && /^\d+d$/.test(daysOrTtl.trim())) {
    const n = Math.max(1, Math.min(3650, parseInt(daysOrTtl, 10) || DEFAULT_AUTH_SESSION_DAYS));
    return { days: n, ttl: `${n}d` };
  }
  const parsed = parseAuthSessionDays(daysOrTtl);
  const days = parsed === "none" ? 365 : parsed;
  return { days, ttl: `${days}d` };
}

export function isSessionExpiredForDays(payload, authDays, nowSec = Math.floor(Date.now() / 1000)) {
  if (authDays === "none") return false;
  if (!payload?.iat) return true;
  return (nowSec - Number(payload.iat)) > authDays * 86400;
}

export async function signSession(payload, daysOrTtl = DEFAULT_AUTH_SESSION_DAYS) {
  const { ttl } = resolveDaysTtl(daysOrTtl);
  return await new SignJWT(payload)
    .setProtectedHeader({ alg: ALG })
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(getKey());
}

export async function verifySession(token) {
  try {
    const { payload } = await jwtVerify(token, getKey());
    return payload;
  } catch {
    return null;
  }
}
