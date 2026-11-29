import crypto from "crypto";

export const OAUTH_COOKIE_MAX_AGE = 10 * 60;

export function createOAuthState() {
  return crypto.randomBytes(32).toString("base64url");
}

export function isValidOAuthState(actual: string | null, expected: string | undefined) {
  if (!actual || !expected) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

export function createPkcePair() {
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function pendingKey() {
  const secret = process.env.FACEBOOK_APP_SECRET;
  if (!secret) throw new Error("Facebook app credentials not configured");
  return crypto.createHash("sha256").update(`postinet:facebook:pending:${secret}`).digest();
}

export type PendingFacebookAuthorization = {
  userId: string;
  userAccessToken: string;
  expiresAt: number | null;
  platformUserId: string | null;
  platformUsername: string | null;
  createdAt: number;
};

export function sealPendingFacebookAuthorization(value: PendingFacebookAuthorization) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", pendingKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url")).join(".");
}

export function openPendingFacebookAuthorization(value: string): PendingFacebookAuthorization {
  const [ivValue, tagValue, ciphertextValue] = value.split(".");
  if (!ivValue || !tagValue || !ciphertextValue) throw new Error("Invalid pending Facebook authorization");
  const decipher = crypto.createDecipheriv("aes-256-gcm", pendingKey(), Buffer.from(ivValue, "base64url"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plaintext) as PendingFacebookAuthorization;
  if (!parsed.userId || !parsed.userAccessToken || Date.now() - parsed.createdAt > OAUTH_COOKIE_MAX_AGE * 1000) {
    throw new Error("Pending Facebook authorization expired");
  }
  return parsed;
}
