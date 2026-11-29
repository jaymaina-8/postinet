"use client";

import { fetchFacebookAccounts } from "@/lib/facebook/account-metadata";

import { Suspense, useEffect, useState, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import supabase from "@/lib/supabaseClient";
import { PLATFORMS, PLATFORM_LABELS, Platform } from "@/lib/platforms";

interface ConnectedAccount {
  id: string;
  platform: Platform;
  platform_username: string | null;
  facebook_page_name: string | null;
  connected: boolean;
  created_at: string;
  expires_at: number | null;
  profile_picture_url?: string | null;
  connection_status?: string;
  platform_account_id?: string;
  granted_scopes?: string[];
  publishing_capabilities?: { direct?: boolean; inbox?: boolean };
  provider_metadata?: { sandbox?: boolean };
}

type FacebookSelectionPage = {
  id: string;
  name: string;
  category: string | null;
  pictureUrl: string | null;
  connected: boolean;
};

// Wrapper component to handle Suspense for useSearchParams
export default function AccountsPage() {
  return (
    <Suspense fallback={<div className="text-center py-12 text-zinc-500">Loading accounts...</div>}>
      <AccountsPageContent />
    </Suspense>
  );
}

function AccountsPageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const facebookResult = searchParams.get("facebook");
  const facebookConnected = facebookResult === "connected";
  const facebookSelecting = facebookResult === "select";
  const youtubeConnected = searchParams.get("youtube");
  const facebookError = searchParams.get("facebook_error");
  const youtubeError = searchParams.get("youtube_error");
  const instagramConnected = searchParams.get("instagram") === "connected";
  const instagramError = searchParams.get("instagram_error");
  const tiktokConnected = searchParams.get("tiktok") === "connected";
  const tiktokError = searchParams.get("tiktok_error");
  const onboarding = searchParams.get("onboarding") === "1";
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [facebookPages, setFacebookPages] = useState<FacebookSelectionPage[]>([]);
  const [selectedFacebookPageIds, setSelectedFacebookPageIds] = useState<string[]>([]);

  async function fetchAccounts() {
    console.log('fetchAccounts called');
    setLoading(true);
    try {
      // First check if user is authenticated
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      
      if (sessionError) {
        console.error("Session error:", sessionError);
        setError("Authentication error. Please try logging in again.");
        setLoading(false);
        return;
      }

      if (!session) {
        // User not logged in, accounts will be empty
        setAccounts([]);
        setLoading(false);
        return;
      }

      let accountsData: ConnectedAccount[] = [];
      let accountsError = null;

      const [facebookResult, youtubeResponse, instagramResponse, tiktokResponse] = await Promise.all([
        fetchFacebookAccounts(),
        fetch("/api/youtube/connection?validate=1", { cache: "no-store" }),
        fetch("/api/instagram/accounts?validate=1"),
        fetch("/api/tiktok/accounts?validate=1"),
      ]);

      if (facebookResult.error && !facebookResult.error.message?.includes("does not exist")) {
        accountsError = facebookResult.error;
      }

      const facebookAccounts = (facebookResult.data || []) as ConnectedAccount[];

      const youtubeBody = await youtubeResponse.json().catch(() => ({ accounts: [] }));
      const youtubeAccounts = (youtubeResponse.ok ? youtubeBody.accounts || [] : []).map((acc: any) => ({
        id: acc.id,
        platform: PLATFORMS.YOUTUBE,
        platform_username: acc.display_name || null,
        facebook_page_name: null,
        connected: acc.connected,
        connection_status: acc.connection_status,
        profile_picture_url: acc.profile_picture_url || null,
        platform_account_id: acc.platform_account_id,
        created_at: acc.created_at,
        expires_at: acc.token_expires_at ? new Date(acc.token_expires_at).getTime() : null,
      })) as ConnectedAccount[];

      const instagramBody = await instagramResponse.json().catch(() => ({ accounts: [] }));
      const instagramAccounts = instagramResponse.ok
        ? (instagramBody.accounts || []).map((acc: any) => ({
            id: acc.id,
            platform: PLATFORMS.INSTAGRAM,
            platform_username: acc.username || acc.display_name || null,
            facebook_page_name: null,
            connected: acc.connection_status === "connected",
            connection_status: acc.connection_status,
            profile_picture_url: acc.profile_picture_url || null,
            platform_account_id: acc.platform_account_id,
            created_at: acc.connected_at || acc.created_at,
            expires_at: acc.token_expires_at ? new Date(acc.token_expires_at).getTime() : null,
          })) as ConnectedAccount[]
        : [];

      const tiktokBody = await tiktokResponse.json().catch(() => ({ accounts: [] }));
      const tiktokAccounts = tiktokResponse.ok ? (tiktokBody.accounts || []).map((acc: any) => ({
        id: acc.id, platform: PLATFORMS.TIKTOK, platform_username: acc.username || acc.display_name || null,
        facebook_page_name: null, connected: acc.connection_status === "connected", connection_status: acc.connection_status,
        profile_picture_url: acc.profile_picture_url || null, platform_account_id: acc.platform_account_id,
        created_at: acc.connected_at || acc.created_at, expires_at: acc.token_expires_at ? new Date(acc.token_expires_at).getTime() : null,
        granted_scopes: acc.granted_scopes || [], publishing_capabilities: acc.publishing_capabilities || {}, provider_metadata: acc.provider_metadata || {},
      })) as ConnectedAccount[] : [];

      accountsData = [...facebookAccounts, ...youtubeAccounts, ...instagramAccounts, ...tiktokAccounts];

      // Check if error exists AND has meaningful content
      if (accountsError && accountsError.message) {
        console.error("Error fetching accounts:", accountsError.message);
        setError(accountsError.message || "Failed to fetch connected accounts");
      } else {
        console.log('Accounts fetched:', accountsData);
        setAccounts(accountsData || []);
      }
    } catch (err) {
      console.error("Unexpected error fetching accounts:", err);
      setError("An unexpected error occurred");
    } finally {
      setLoading(false);
    }
  }

  // Force a server refresh after OAuth redirect so server components re-fetch data
  useEffect(() => {
    // Force server refresh if Facebook OAuth completed
    if (facebookConnected) {
      console.log('Facebook OAuth callback detected, refreshing data...');
      router.refresh();
      setSuccess('🎉 Facebook Page connected successfully!');
      // Refetch immediately, then retry after a delay to ensure data is loaded
      fetchAccounts();
      // Add a small delay and retry to ensure database write has completed
      const retryTimeout = setTimeout(() => {
        console.log('Retrying fetchAccounts after OAuth callback...');
        fetchAccounts();
        // Clean up URL params after fetching
        window.history.replaceState({}, '', window.location.pathname);
      }, 1500);
      return () => clearTimeout(retryTimeout);
    } else if (youtubeConnected === 'connected') {
      setSuccess('🎉 YouTube channel connected successfully!');
      setTimeout(() => {
        fetchAccounts();
        window.history.replaceState({}, '', window.location.pathname);
      }, 1000);
    } else if (instagramConnected) {
      setSuccess('Instagram account connected successfully!');
      fetchAccounts();
      window.history.replaceState({}, '', window.location.pathname);
    } else if (tiktokConnected) {
      setSuccess('TikTok account connected successfully!'); fetchAccounts(); window.history.replaceState({}, '', window.location.pathname);
    } else if (facebookError) {
      setError(`Facebook connection failed: ${decodeURIComponent(facebookError)}`);
      setTimeout(() => {
        window.history.replaceState({}, '', window.location.pathname);
      }, 100);
    } else if (youtubeError) {
      setError(`YouTube connection failed: ${decodeURIComponent(youtubeError)}`);
      setTimeout(() => {
        window.history.replaceState({}, '', window.location.pathname);
      }, 100);
    } else if (instagramError) {
      setError(`Instagram connection failed: ${decodeURIComponent(instagramError)}`);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (tiktokError) {
      setError(`TikTok connection failed: ${decodeURIComponent(tiktokError)}`); window.history.replaceState({}, '', window.location.pathname);
    }
  }, [facebookConnected, youtubeConnected, instagramConnected, tiktokConnected, facebookError, youtubeError, instagramError, tiktokError, router]);

  useEffect(() => {
    if (!facebookSelecting) return;
    fetch("/api/facebook/selection", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Unable to load Facebook Pages");
        setFacebookPages(body.pages || []);
        setSelectedFacebookPageIds([]);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Unable to load Facebook Pages"));
  }, [facebookSelecting]);

  async function connectSelectedFacebookPages() {
    setActionLoading(PLATFORMS.FACEBOOK);
    setError(null);
    try {
      const response = await fetch("/api/facebook/selection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageIds: selectedFacebookPageIds }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Unable to connect Facebook Pages");
      setSuccess(`${body.connected} Facebook Page${body.connected === 1 ? "" : "s"} connected.`);
      window.history.replaceState({}, "", window.location.pathname);
      setFacebookPages([]);
      await fetchAccounts();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to connect Facebook Pages");
    } finally {
      setActionLoading(null);
    }
  }

  useEffect(() => {
    // Fetch accounts data on initial load
    fetchAccounts();
  }, []);
  
  // Auto-dismiss success message after 5 seconds
  useEffect(() => {
    if (success) {
      const timer = setTimeout(() => {
        setSuccess(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [success]);

  function isTokenExpired(expiresAt: number | null): boolean {
    if (!expiresAt) return false;
    return Date.now() > expiresAt;
  }

  async function handleConnect(platform: Platform) {
    setActionLoading(platform);
    setError(null);
    setSuccess(null);

    if (platform === PLATFORMS.FACEBOOK || platform === PLATFORMS.INSTAGRAM || platform === PLATFORMS.TIKTOK) {
      try {
        const response = await fetch(
          platform === PLATFORMS.FACEBOOK ? "/api/facebook/auth-url" : platform === PLATFORMS.INSTAGRAM ? "/api/instagram/auth-url" : "/api/tiktok/auth-url",
          { method: "GET" },
        );
        if (!response.ok) {
          const contentType = response.headers.get("content-type");
          if (contentType && contentType.includes("application/json")) {
            const body = await response.json();
            throw new Error(body.error || `Failed to get ${platform} OAuth URL.`);
          }
          throw new Error(`Server error (${response.status}): ${response.statusText || "Failed to connect"}`);
        }

        const { url } = await response.json();
        if (!url) throw new Error("No OAuth URL received from server.");
        window.location.href = url;
      } catch (err: unknown) {
        console.error(err);
        const message = err instanceof Error ? err.message : "Failed to start OAuth.";
        setError(message);
        setActionLoading(null);
      }
      return;
    }

    // YouTube OAuth is still initiated via our API route
    try {
      const response = await fetch("/api/youtube/auth-url", { method: "GET" });
      if (!response.ok) {
        const contentType = response.headers.get("content-type");
        if (contentType && contentType.includes("application/json")) {
          const body = await response.json();
          throw new Error(body.error || `Failed to get ${platform} OAuth URL.`);
        }
        throw new Error(`Server error (${response.status}): ${response.statusText || "Failed to connect"}`);
      }

      const { url } = await response.json();
      if (!url) throw new Error("No OAuth URL received from server.");
      window.location.href = url;
    } catch (err: unknown) {
      console.error(err);
      const message = err instanceof Error ? err.message : "Failed to start OAuth.";
      setError(message);
      setActionLoading(null);
    }
  }

  async function handleDisconnect(platform: Platform, accountId?: string) {
    try {
      setActionLoading(platform);
      setError(null);
      setSuccess(null);
      
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        setError("You need to be signed in to disconnect.");
        return;
      }

      const endpoint = platform === PLATFORMS.FACEBOOK
        ? `/api/facebook/connection?accountId=${encodeURIComponent(accountId || "")}`
        : platform === PLATFORMS.INSTAGRAM
          ? `/api/instagram/accounts?accountId=${encodeURIComponent(accountId || "")}`
          : platform === PLATFORMS.TIKTOK ? `/api/tiktok/accounts?accountId=${encodeURIComponent(accountId || "")}`
          : `/api/youtube/connection?accountId=${encodeURIComponent(accountId || "")}`;
      
      const response = await fetch(endpoint, {
        method: "DELETE",
      });
      
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error || "Failed to disconnect account.");
      }
      
      setSuccess(`${PLATFORM_LABELS[platform]} disconnected successfully.`);
      fetchAccounts();
    } catch (err: unknown) {
      console.error(err);
      const message = err instanceof Error ? err.message : "Failed to disconnect account.";
      setError(message);
    } finally {
      setActionLoading(null);
    }
  }

  function getAccountByPlatform(platform: Platform): ConnectedAccount | undefined {
    const account = accounts.find(acc => acc.platform === platform);
    // For Facebook, ensure it has a verified connection
    if (platform === PLATFORMS.FACEBOOK && account) {
      // Type assertion needed since we filter in fetchAccounts, but double-check here
      return account;
    }
    return account;
  }

  function getPlatformIcon(platform: Platform) {
    switch (platform) {
      case PLATFORMS.FACEBOOK:
        return (
          <div className="w-12 h-12 rounded-xl bg-blue-600 flex items-center justify-center">
            <svg className="w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
              <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
            </svg>
          </div>
        );
      case PLATFORMS.YOUTUBE:
        return (
          <div className="w-12 h-12 rounded-xl bg-red-600 flex items-center justify-center">
            <svg className="w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
              <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
            </svg>
          </div>
        );
      case PLATFORMS.INSTAGRAM:
        return (
          <div className="w-12 h-12 rounded-xl bg-linear-to-br from-purple-600 via-pink-500 to-orange-400 flex items-center justify-center">
            <svg className="w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z" />
            </svg>
          </div>
        );
      case PLATFORMS.TIKTOK:
        return <div className="w-12 h-12 rounded-xl bg-black border border-zinc-700 flex items-center justify-center text-white text-xl font-bold">♪</div>;
      default:
        return null;
    }
  }

  const platformsToShow: Platform[] = [PLATFORMS.FACEBOOK, PLATFORMS.YOUTUBE, PLATFORMS.INSTAGRAM, PLATFORMS.TIKTOK];

  // Previous structure: platform cards with inline actions and security footer.
  return (
    <div className="max-w-5xl mx-auto pt-4 pb-8 space-y-6">
      <div>
        <h1 className="text-3xl font-semibold text-white">Social accounts</h1>
        <p className="text-zinc-400">
          Connect and secure your publishing destinations.
        </p>
      </div>

      {onboarding && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
          <p className="text-emerald-200 font-medium">
            One more step: connect at least one selected platform to continue.
          </p>
          <p className="text-emerald-200/80 text-sm mt-1">
            After connecting, you’ll be able to access the rest of your dashboard.
          </p>
        </div>
      )}

      {/* Success/Error Messages */}
      {success && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
          <div className="flex items-center justify-between">
            <p className="text-emerald-200 font-medium">{success}</p>
            <button
              onClick={() => setSuccess(null)}
              className="text-emerald-200 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}
      
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4">
          <div className="flex items-center justify-between">
            <p className="text-rose-200 font-medium">{error}</p>
            <button
              onClick={() => setError(null)}
              className="text-rose-200 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {facebookSelecting && (
        <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-5 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Choose Facebook Pages</h2>
            <p className="text-sm text-zinc-300">Select one or more authorized Pages. Existing Page connections stay connected.</p>
          </div>
          {facebookPages.length === 0 ? (
            <p className="text-sm text-zinc-400">Loading authorized Pages...</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {facebookPages.map((page) => {
                const checked = selectedFacebookPageIds.includes(page.id);
                return (
                  <label key={page.id} className="flex items-center gap-3 rounded-lg border border-zinc-700 bg-zinc-950/70 p-3">
                    {page.pictureUrl ? <img src={page.pictureUrl} alt="" className="h-10 w-10 rounded-lg object-cover" /> : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-zinc-100">{page.name}</span>
                      <span className="block text-xs text-zinc-500">{page.connected ? "Connected · select to refresh" : page.category || "Facebook Page"}</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => setSelectedFacebookPageIds((current) => event.target.checked
                        ? [...current, page.id]
                        : current.filter((id) => id !== page.id))}
                      className="h-4 w-4 accent-emerald-500"
                    />
                  </label>
                );
              })}
            </div>
          )}
          <button
            onClick={connectSelectedFacebookPages}
            disabled={actionLoading === PLATFORMS.FACEBOOK || selectedFacebookPageIds.length === 0}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 disabled:opacity-50"
          >
            {actionLoading === PLATFORMS.FACEBOOK ? "Connecting..." : "Connect selected Pages"}
          </button>
        </div>
      )}

      {loading ? (
        <div className="text-center py-12 text-zinc-500">Loading accounts...</div>
      ) : (
        <div className="space-y-4">
          {platformsToShow.map((platform) => {
            const platformAccounts = accounts.filter((item) => item.platform === platform);
            return (
              <div
                key={platform}
                className="border border-zinc-800 bg-zinc-900/60 rounded-xl p-6"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-4">
                    {getPlatformIcon(platform)}
                    <div>
                      <h3 className="text-lg font-semibold text-white">
                        {PLATFORM_LABELS[platform]}
                      </h3>
                      <p className="mt-1 text-sm text-zinc-400">
                        {platformAccounts.filter((item) => item.connected && !isTokenExpired(item.expires_at)).length} connected
                        {platformAccounts.length ? ` · ${platformAccounts.length} total` : ""}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => handleConnect(platform)}
                    disabled={actionLoading === platform}
                    className="w-full sm:w-auto px-4 py-2 bg-emerald-500 text-zinc-950 text-sm font-semibold rounded-lg hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {actionLoading === platform ? "Connecting..." : platformAccounts.length ? "Add account" : "Connect account"}
                  </button>
                </div>

                {platformAccounts.length > 0 && (
                  <div className="mt-4 border-t border-zinc-800 pt-4 space-y-2">
                    {platformAccounts.map((item) => (
                      <div key={item.id} className="flex items-center justify-between rounded-lg bg-zinc-950 px-3 py-2">
                        <div className="flex items-center gap-3">
                          {item.profile_picture_url ? (
                            <img src={item.profile_picture_url} alt="" className="h-8 w-8 rounded-lg object-cover" />
                          ) : null}
                          <div>
                            <p className="text-sm text-zinc-200">{item.facebook_page_name || ((platform === PLATFORMS.INSTAGRAM || platform === PLATFORMS.TIKTOK) ? `${item.platform_username || PLATFORM_LABELS[platform]}` : item.platform_username || "YouTube channel")}</p>
                            <p className={`text-xs ${item.connected && !isTokenExpired(item.expires_at) ? "text-emerald-400" : "text-rose-300"}`}>
                              {item.connected && !isTokenExpired(item.expires_at) ? "Connected" : "Reconnect required"}
                            </p>
                            {platform === PLATFORMS.TIKTOK && <p className="text-xs text-zinc-500">{item.publishing_capabilities?.direct ? "Direct Post" : "No Direct Post"} · {item.publishing_capabilities?.inbox ? "Send to TikTok" : "No assisted upload"}{item.provider_metadata?.sandbox !== false ? " · Sandbox" : ""}</p>}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          {(!item.connected || isTokenExpired(item.expires_at)) && (
                            <button onClick={() => handleConnect(platform)} className="text-xs font-medium text-emerald-400 hover:text-emerald-300">Reconnect</button>
                          )}
                          <button
                            onClick={() => handleDisconnect(platform, item.id)}
                            className="text-xs text-zinc-400 hover:text-white"
                          >
                            Disconnect
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Help Section */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h3 className="text-lg font-semibold text-white mb-3">Security & control</h3>
        <div className="space-y-2 text-sm text-zinc-400">
          <p>
            <strong>Facebook:</strong> You need a Facebook Page (not a personal profile) to publish content. 
            Make sure you are an admin of the page you want to connect.
          </p>
          <p>
            <strong>YouTube:</strong> Connect your Google account that owns the YouTube channel you want to publish to.
          </p>
          <p>
            <strong>Instagram:</strong> Connect a professional account through Meta Unified Login. Postinet stores its credential server-side only.
          </p>
          <p><strong>TikTok:</strong> Sandbox and unaudited Direct Post remain restricted. “Send to TikTok” requires finishing the post in TikTok.</p>
          <p>
            <strong>Token Expired?</strong> Social media tokens expire periodically for security. 
            Simply click "Reconnect" to refresh your connection.
          </p>
        </div>
      </div>
    </div>
  );
}



