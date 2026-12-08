export async function prepareMediaUpload(file: File, purpose?: "tiktok-video"): Promise<{ signedUrl: string; url: string }> {
  const response = await fetch("/api/upload", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: file.type, size: file.size, purpose }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.signedUrl || !result.url) {
    throw new Error(result?.error || "Could not prepare the upload. Try again.");
  }
  return result;
}
