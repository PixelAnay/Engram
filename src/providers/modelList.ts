/**
 * providers/modelList.ts
 *
 * Turns the raw model list a server returns into the list shown in the
 * model picker: chat models only, no duplicates, sorted.
 */

/**
 * Model families that cannot hold a chat: embeddings, speech, images,
 * moderation, reranking and legacy completion-only models. Matching models are
 * hidden from the picker; their IDs can still be typed in by hand.
 */
const NON_CHAT_PATTERN =
  /(embed|whisper|tts|transcribe|dall-e|gpt-image|imagen|veo|sora|moderation|rerank|^babbage|^davinci|^text-search|^aqa$)/i;

export function isChatModel(id: string): boolean {
  return !NON_CHAT_PATTERN.test(id);
}

/**
 * Gemini's OpenAI-compatible endpoint lists IDs as "models/gemini-2.5-flash";
 * the chat endpoint takes the bare ID.
 */
export function bareModelId(id: string): string {
  return id.replace(/^models\//, '');
}

export function normalizeModelIds(ids: unknown[]): string[] {
  const seen = new Set<string>();
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const id = bareModelId(raw.trim());
    if (id && isChatModel(id)) seen.add(id);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
}

/** Pull a readable error out of a JSON error body, falling back to the HTTP status. */
export function describeHttpError(status: number, json: unknown): string {
  const body = json as { error?: { message?: string } | string; message?: string } | null;
  const msg =
    (typeof body?.error === 'string' ? body.error : body?.error?.message) ||
    body?.message ||
    '';
  const hint =
    status === 401 || status === 403 ? ' Check the API key.' :
    status === 404 ? ' Check the base URL.' : '';
  return `${msg || `HTTP ${status}`}${hint}`;
}
