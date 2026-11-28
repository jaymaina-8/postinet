type FacebookAccount = {
  id: string;
  platform: string;
  platform_username: string | null;
  facebook_page_name: string | null;
  facebook_page_id: string | null;
  created_at: string;
  expires_at: number | null;
  connected: boolean;
};

export async function fetchFacebookAccounts(): Promise<{
  data: FacebookAccount[] | null;
  error: { message: string; code?: string } | null;
}> {
  try {
    const response = await fetch("/api/facebook/connection", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const { account } = await response.json();
    return { data: account?.connected ? [account] : [], error: null };
  } catch {
    return { data: null, error: { message: "Unable to load Facebook connection" } };
  }
}

export async function fetchFacebookAccount() {
  const { data, error } = await fetchFacebookAccounts();
  return { data: data?.[0] ?? null, error };
}
