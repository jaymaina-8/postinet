export const INSTAGRAM_OAUTH_COOKIE = "postinet_instagram_oauth";

export function instagramOAuthCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/instagram/callback",
  };
}
