import { ok } from "@/lib/api";
import { clearSessionCookie } from "@/lib/auth";

export async function POST() {
  await clearSessionCookie({ manual: true });
  return ok({ loggedOut: true });
}
