import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TIKTOK_OAUTH_COOKIE = "postinet_tiktok_oauth";
export const TIKTOK_OAUTH_TTL_SECONDS = 10 * 60;

type Payload = { nonce: string; userId: string; issuedAt: number };
const sign = (value: string, secret: string) => createHmac("sha256", secret).update(value).digest("base64url");

export function createTikTokOAuthState(userId: string, secret: string, now = Date.now()) {
  const encoded = Buffer.from(JSON.stringify({
    nonce: randomBytes(32).toString("base64url"), userId, issuedAt: Math.floor(now / 1000),
  } satisfies Payload)).toString("base64url");
  const state = `${encoded}.${sign(encoded, secret)}`;
  return { state, cookieValue: createHash("sha256").update(state).digest("base64url") };
}

export function validateTikTokOAuthState(input: { state: string | null; cookieValue?: string; userId: string; secret: string; now?: number }) {
  if (!input.state || !input.cookieValue) return false;
  const [encoded, signature, extra] = input.state.split(".");
  if (!encoded || !signature || extra) return false;
  const expectedSignature = sign(encoded, input.secret);
  const expectedCookie = createHash("sha256").update(input.state).digest("base64url");
  if (signature.length !== expectedSignature.length || input.cookieValue.length !== expectedCookie.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature)) ||
      !timingSafeEqual(Buffer.from(input.cookieValue), Buffer.from(expectedCookie))) return false;
  try {
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Payload;
    const now = Math.floor((input.now ?? Date.now()) / 1000);
    return value.userId === input.userId && value.nonce.length >= 32 && value.issuedAt <= now && now - value.issuedAt <= TIKTOK_OAUTH_TTL_SECONDS;
  } catch { return false; }
}

export function tikTokOAuthCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/api/tiktok" };
}
