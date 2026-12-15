// Self-check for login session duration parsing, JWT TTL signing, expiry check, and app_settings persistence.
// Run: node scripts/test-auth-settings.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-key-for-auth-settings";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-auth-"));
process.env.BILLBHARAT_DATA_DIR = tmpDir;

const {
  AUTH_SESSION_SETTING_KEY,
  DEFAULT_AUTH_SESSION_DAYS,
  isSessionExpiredForDays,
  parseAuthSessionDays,
  signSession,
  verifySession
} = await import("../lib/auth-session.js");
const { setSetting, getSetting } = await import("../lib/db.js");

assert.equal(parseAuthSessionDays(null), DEFAULT_AUTH_SESSION_DAYS);
assert.equal(parseAuthSessionDays(undefined), 7);
assert.equal(parseAuthSessionDays("none"), "none");
assert.equal(parseAuthSessionDays("OFF"), "none");
assert.equal(parseAuthSessionDays("0"), "none");
assert.equal(parseAuthSessionDays("30"), 30);
assert.equal(parseAuthSessionDays(15), 15);
assert.equal(parseAuthSessionDays(-5), 7);
assert.equal(parseAuthSessionDays("abc"), 7);

await setSetting(AUTH_SESSION_SETTING_KEY, "none");
assert.equal(parseAuthSessionDays(await getSetting(AUTH_SESSION_SETTING_KEY)), "none");

await setSetting(AUTH_SESSION_SETTING_KEY, "14");
assert.equal(parseAuthSessionDays(await getSetting(AUTH_SESSION_SETTING_KEY)), 14);

const tok = await signSession({ sub: "u1", email: "owner@example.com", name: "Owner", role: "admin" }, 14);
const payload = await verifySession(tok);
assert.equal(payload.sub, "u1");
assert.ok(payload.exp - payload.iat >= 14 * 86400 - 5 && payload.exp - payload.iat <= 14 * 86400 + 5);

// Age enforcement against setting:
assert.equal(isSessionExpiredForDays(payload, 14, payload.iat + 13 * 86400), false);
assert.equal(isSessionExpiredForDays(payload, 14, payload.iat + 15 * 86400), true);
assert.equal(isSessionExpiredForDays(payload, 3, payload.iat + 4 * 86400), true);
assert.equal(isSessionExpiredForDays(payload, "none", payload.iat + 100 * 86400), false);

console.log("auth settings: all checks passed");
