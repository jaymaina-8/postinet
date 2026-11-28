export function publishingAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.PUBLISHING_ENABLED === "true" &&
    env.NODE_ENV === "production" &&
    env.VERCEL_ENV === "production"
  );
}

export function publishingUnavailable(): Response | undefined {
  if (!publishingAllowed()) {
    return Response.json({ error: "Publishing is disabled" }, { status: 503 });
  }
}

export function requirePublishing(): void {
  if (!publishingAllowed()) throw new Error("Publishing is disabled");
}
