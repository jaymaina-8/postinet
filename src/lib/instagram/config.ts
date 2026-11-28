export const INSTAGRAM_GRAPH_VERSION =
  process.env.INSTAGRAM_GRAPH_API_VERSION?.trim() || "v27.0";

export const INSTAGRAM_GRAPH_BASE = `https://graph.facebook.com/${INSTAGRAM_GRAPH_VERSION}`;

export function getInstagramConfig() {
  const config = {
    appId: process.env.INSTAGRAM_APP_ID?.trim(),
    appSecret: process.env.INSTAGRAM_APP_SECRET?.trim(),
    configId: process.env.INSTAGRAM_CONFIG_ID?.trim(),
    redirectUri: process.env.INSTAGRAM_REDIRECT_URI?.trim(),
  };

  const missing = Object.entries(config)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  if (missing.length) {
    throw new Error(`Instagram is not configured (${missing.join(", ")})`);
  }

  return config as Record<keyof typeof config, string>;
}

