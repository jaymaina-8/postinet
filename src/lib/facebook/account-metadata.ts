type FacebookAccount = {
  id: string;
  platform: string;
  platform_username: string | null;
  facebook_page_name: string | null;
  facebook_page_id: string | null;
  created_at: string;
  expires_at: number | null;
  connected: boolean;
  profile_picture_url?: string | null;
};

export async function fetchFacebookAccounts(): Promise<{
  data: FacebookAccount[] | null;
  error: { message: string; code?: string } | null;
}> {
  try {
    const response = await fetch("/api/facebook/connection", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const { accounts } = await response.json();
    return { data: Array.isArray(accounts) ? accounts : [], error: null };
  } catch {
    return { data: null, error: { message: "Unable to load Facebook connection" } };
  }
}

export async function fetchFacebookAccount() {
  const { data, error } = await fetchFacebookAccounts();
  return { data: data?.[0] ?? null, error };
}
