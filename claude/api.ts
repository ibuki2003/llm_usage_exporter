const API_URL = "https://api.anthropic.com/api/oauth/usage";

/** Reads the OAuth token stored by `claude /login`. */
export async function readAccessToken(path: string): Promise<string> {
  const text = await Deno.readTextFile(path);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // The parser's message quotes the input, which may contain the token.
    throw new Error("Credentials file is not valid JSON");
  }
  const token = data?.claudeAiOauth?.accessToken;
  if (typeof token !== "string" || !token) {
    throw new Error("Credentials file has no claudeAiOauth.accessToken");
  }
  return token;
}

export async function fetchUsage(
  token: string,
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetch(API_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Usage API returned HTTP ${response.status}`);
  }
  return await response.json();
}
