import { NextResponse } from "next/server";

const PUBLIC_PATHS = [
  "/login",
  "/signup",
  "/reset-password"
];

function applySecurityHeaders(res) {
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-XSS-Protection", "1; mode=block");
  return res;
}

/**
 * Security headers + DEV_BYPASS_AUTH routing.
 *
 * Authentication and session duration ("none" or N days) are enforced on every
 * server render and API route via getCurrentUser() (lib/auth.js), which reads
 * SQLite app_settings and verifies the JWT + issued-at age. Edge middleware
 * cannot read SQLite or runtime-generated JWT_SECRET, so it leaves auth gating
 * to getCurrentUser() to prevent redirect loops when login is set to "none".
 */
export async function middleware(req) {
  const { pathname } = req.nextUrl;

  if (process.env.DEV_BYPASS_AUTH === "1") {
    if (pathname === "/" || PUBLIC_PATHS.includes(pathname)) {
      const url = req.nextUrl.clone();
      url.pathname = "/dashboard";
      return applySecurityHeaders(NextResponse.redirect(url));
    }
    return applySecurityHeaders(NextResponse.next());
  }

  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
