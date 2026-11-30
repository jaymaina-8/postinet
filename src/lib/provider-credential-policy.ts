export type CredentialAccountIdentity = {
  user_id: string;
  platform: string;
  destination_id: string;
};

export function assertCredentialAccountIdentity(
  expected: CredentialAccountIdentity,
  actual: CredentialAccountIdentity | null | undefined,
) {
  if (!actual || actual.user_id !== expected.user_id || actual.platform !== expected.platform ||
      actual.destination_id !== expected.destination_id) {
    throw new Error("Provider destination is unavailable.");
  }
}
