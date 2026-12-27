import { cookies } from "next/headers";
import { stringFromBase64URL } from "@supabase/ssr";
import ResetPassword from "./ResetPassword";

export const metadata = { referrer: "no-referrer" };

async function hasRecoveryIntent() {
  const project = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!project) return false;
  // Snapshot only the SDK's purpose marker, before browser initialization consumes it.
  // This is not verification: auth-js must also successfully exchange the one-time code.
  const key = `sb-${new URL(project).hostname.split(".")[0]}-auth-token-code-verifier`;
  const value = (await cookies()).get(key)?.value;
  if (!value) return false;
  try {
    const stored = JSON.parse(value.startsWith("base64-") ? stringFromBase64URL(value.slice(7)) : value);
    return typeof stored === "string" && /^[^/]+\/PASSWORD_RECOVERY$/.test(stored);
  } catch { return false; }
}

export default async function ResetPasswordPage({ searchParams }: {
  searchParams: Promise<{ code?: string }>;
}) {
  // The SDK can clean the browser URL before React mounts.
  const hadCode = Boolean((await searchParams).code);
  return <ResetPassword hadCode={hadCode} recoveryIntent={hadCode && await hasRecoveryIntent()} />;
}
