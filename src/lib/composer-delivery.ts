export type DestinationAttempt = { id: string; prepared: boolean; result?: string };

export async function deliverToDestinations<T extends { platform: string; accountId: string; name: string | null }>(
  destinations: T[],
  attempts: Map<string, DestinationAttempt>,
  prepare: (destination: T, id: string) => Promise<void>,
  send: (destination: T, id: string) => Promise<string>,
) {
  const completed: string[] = [];
  const incomplete: string[] = [];
  for (const destination of destinations) {
    const key = JSON.stringify([destination.platform, destination.accountId]);
    const label = destination.name ? `${destination.platform} (${destination.name})` : destination.platform;
    const attempt = attempts.get(key) ?? { id: crypto.randomUUID(), prepared: false };
    attempts.set(key, attempt);
    try {
      if (!attempt.result) {
        if (!attempt.prepared) {
          await prepare(destination, attempt.id);
          attempt.prepared = true;
        }
        attempt.result = await send(destination, attempt.id);
      }
      completed.push(`${label}: ${attempt.result}`);
    } catch (error) {
      incomplete.push(`${label}: ${error instanceof Error ? error.message : "Could not confirm the result. Check History."}`);
    }
  }
  return { completed, incomplete };
}
