import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const STATE_TTL_SECONDS = 10 * 60;

type StatePayload = {
  nonce: string;
  userId: string;
  issuedAt: number;
};

function encode(value: string) {
  return Buffer.from(value).toString("base64url");
}

function decode(value: string) {
  return Buffer.from(value, "base64url").toString("utf8");
}

function signature(payload: string, secret: string) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createInstagramOAuthState(userId: string, secret: string, now = Date.now()) {
  const payload: StatePayload = {
    nonce: randomBytes(32).toString("base64url"),
    userId,
    issuedAt: Math.floor(now / 1000),
  };
  const encoded = encode(JSON.stringify(payload));
  const state = `${encoded}.${signature(encoded, secret)}`;
  return {
    state,
    cookieValue: createHash("sha256").update(state).digest("base64url"),
  };
}

export function validateInstagramOAuthState(input: {
  state: string | null;
  cookieValue: string | undefined;
  userId: string;
  secret: string;
  now?: number;
}) {
  if (!input.state || !input.cookieValue) return false;
  const [encoded, providedSignature, extra] = input.state.split(".");
  if (!encoded || !providedSignature || extra) return false;

  const expectedSignature = signature(encoded, input.secret);
  const expectedCookie = createHash("sha256").update(input.state).digest("base64url");
  const signaturesMatch =
    providedSignature.length === expectedSignature.length &&
    timingSafeEqual(Buffer.from(providedSignature), Buffer.from(expectedSignature));
  const cookiesMatch =
    input.cookieValue.length === expectedCookie.length &&
    timingSafeEqual(Buffer.from(input.cookieValue), Buffer.from(expectedCookie));
  if (!signaturesMatch || !cookiesMatch) return false;

  try {
    const payload = JSON.parse(decode(encoded)) as StatePayload;
    const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000);
    return (
      payload.userId === input.userId &&
      typeof payload.nonce === "string" &&
      payload.nonce.length >= 32 &&
      payload.issuedAt <= nowSeconds &&
      nowSeconds - payload.issuedAt <= STATE_TTL_SECONDS
    );
  } catch {
    return false;
  }
}

