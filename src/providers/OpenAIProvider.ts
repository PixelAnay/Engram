/**
 * providers/OpenAIProvider.ts
 *
 * OpenAI-compatible adapter. Covers ~90% of providers:
 *   OpenAI, DeepSeek, Mistral, xAI, Together, Moonshot, Qwen,
 *   Perplexity, Cohere, Ollama, LM Studio, llama.cpp, OpenRouter,
 *   and Google Gemini (via its OpenAI-compat shim).
 *
 * Auth: Authorization: Bearer <apiKey>  (empty string ok for local providers)
 * Streaming: SSE  data: {...}  \u2026  data: [DONE]
 */

import type { AIProvider, StreamOptions, ProviderStatus } from './types';
import type { ChatMessage, StreamChunk, ToolCall } from '../types';
import { requestUrl } from 'obsidian';
import { sanitizeForApi } from './sanitize';
import { normalizeModelIds, describeHttpError } from './modelList';
import { STREAMING_BLOCKED_NOTICE } from './constants';

/** requestUrl's .json getter throws on a non-JSON body (e.g. an HTML 404 page). */
function safeJson(res: { json: unknown }): unknown {
  try { return res.json; } catch { return null; }
}

// ─── Raw SSE types ────────────────────────────────────────────────────────────

interface DeltaToolCall {
  index: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface StreamDelta {
  content?: string | null;
  tool_calls?: DeltaToolCall[];
}

interface StreamChoice {
  delta: StreamDelta;
  finish_reason: string | null;
}

interface RawStreamChunk {
  choices: StreamChoice[];
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export class OpenAIProvider implements AIProvider {
  readonly name: string;
  readonly supportsTools = true;

  private baseUrl: string;
  private apiKey: string;
  /** Set once the browser has blocked streaming but a plain request got through. */
  private streamingBlocked = false;

  constructor(name: string, baseUrl: string, apiKey: string) {
    this.name = name;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
  }

  // ── Health check ────────────────────────────────────────────────────────────

  async healthCheck(model?: string): Promise<ProviderStatus> {
    const start = Date.now();
    try {
      // Always a free GET /models — never a billable chat completion.
      const res = await requestUrl({
        url: `${this.baseUrl}/models`,
        method: 'GET',
        headers: this.headers(),
        throw: false,
      });

      if (res.status !== 200) {
        const errMsg = (res.json as { error?: { message?: string } } | null)?.error?.message || `HTTP ${res.status}`;
        throw new Error(errMsg);
      }

      const data = res.json as { data?: Array<{ id: string }> };
      const ids = (data?.data ?? []).map(m => m.id);
      if (model) {
        const bare = (id: string) => id.replace(/^models\//, '');
        const found = ids.length === 0 || ids.some(id => id === model || bare(id) === bare(model));
        return { ok: true, model, latencyMs: Date.now() - start, modelFound: found };
      }
      return { ok: true, model: ids[0] ?? 'unknown', latencyMs: Date.now() - start };
    } catch (e) {
      throw new Error(`Connection failed: ${(e as Error).message}`);
    }
  }

  // ── List models ─────────────────────────────────────────────────────────────

  async listModels(): Promise<string[]> {
    let res;
    try {
      res = await requestUrl({
        url: `${this.baseUrl}/models`,
        method: 'GET',
        headers: this.headers(),
        throw: false,
      });
    } catch (e) {
      throw new Error(`Could not reach ${this.baseUrl}: ${(e as Error).message}`);
    }
    if (res.status !== 200) throw new Error(describeHttpError(res.status, safeJson(res)));
    const data = (safeJson(res) as { data?: Array<{ id?: unknown }> } | null)?.data;
    if (!Array.isArray(data)) {
      throw new Error(`${this.baseUrl}/models did not return a model list. Check the base URL.`);
    }
    return normalizeModelIds(data.map(m => m?.id));
  }

  // ── Stream ──────────────────────────────────────────────────────────────────

  async stream(
    messages: ChatMessage[],
    options: StreamOptions,
    onChunk: (chunk: StreamChunk) => void
  ): Promise<{ toolCalls: ToolCall[]; text: string; finishReason: string | null }> {
    // Strict OpenAI-compat providers (DeepSeek, Mistral, Qwen, ...) reject empty
    // assistant messages, unknown fields and unanswered tool calls. Clean the history.
    const sanitizedMessages = sanitizeForApi(messages);

    const body: Record<string, unknown> = {
      model: options.model,
      messages: sanitizedMessages,
      stream: true,
    };

    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools;
      body.tool_choice = options.toolChoice ?? 'auto';
    }

    if (options.maxTokens) {
      // OpenAI's own API renamed the parameter (newer models reject max_tokens);
      // compatible servers still expect max_tokens.
      if (/(^|\/\/)api\.openai\.com/.test(this.baseUrl)) body.max_completion_tokens = options.maxTokens;
      else body.max_tokens = options.maxTokens;
    }

    // The browser's fetch is subject to CORS; requestUrl is not. Once fetch has
    // been blocked for this server, go straight to the plain request.
    if (this.streamingBlocked) return this.completeWithoutStreaming(body, options, onChunk);

    let response: Response;
    try {
      // Use native fetch for streaming (requestUrl doesn't support SSE streaming)
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.headers(),
        },
        body: JSON.stringify(body),
        signal: options.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        onChunk({ type: 'done' });
        return { toolCalls: [], text: '', finishReason: 'abort' };
      }
      // "Failed to fetch" is what a CORS block looks like. Retry without streaming.
      return this.completeWithoutStreaming(body, options, onChunk);
    }

    if (!response.ok) {
      const text = await response.text();
      const msg = `Provider error ${response.status}: ${text.slice(0, 300)}`;
      onChunk({ type: 'error', error: msg });
      return { toolCalls: [], text: '', finishReason: 'error' };
    }

    if (!response.body) {
      onChunk({ type: 'error', error: 'No response body' });
      return { toolCalls: [], text: '', finishReason: 'error' };
    }

    // Parse SSE stream
    let assistantText = '';
    let finishReason: string | null = null;
    const partialToolCalls: Record<number, { id: string; name: string; args: string }> = {};

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        // Normalize carriage returns to avoid trailing \r (M-20)
        const normalizedBuffer = buffer.replace(/\r\n/g, '\n');
        const lines = normalizedBuffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') { finishReason = finishReason ?? 'stop'; continue; }

          let chunk: RawStreamChunk;
          try { chunk = JSON.parse(payload) as RawStreamChunk; } catch { continue; }

          const choice = chunk.choices?.[0];
          if (!choice) continue;

          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta;

          if (delta.content !== undefined && delta.content !== null) {
            assistantText += delta.content;
            onChunk({ type: 'token', content: delta.content });
          }

          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              if (!partialToolCalls[tc.index]) {
                partialToolCalls[tc.index] = { id: tc.id ?? '', name: '', args: '' };
              }
              if (tc.function?.name) partialToolCalls[tc.index].name += tc.function.name;
              if (tc.function?.arguments) partialToolCalls[tc.index].args += tc.function.arguments;
              if (tc.id) partialToolCalls[tc.index].id = tc.id;
            }
          }
        }
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        onChunk({ type: 'done' });
        return { toolCalls: [], text: assistantText, finishReason: 'abort' };
      }
      throw e;
    } finally {
      if (reader) {
        try {
          reader.cancel().catch(() => { /* ignored */ });
        } catch {
          // Ignored
        }
      }
    }

    const toolCalls: ToolCall[] = Object.values(partialToolCalls)
      .filter(tc => tc.name)
      .map(tc => ({
        id: tc.id || `call_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        type: 'function' as const,
        function: { name: tc.name, arguments: tc.args },
      }));

    return { toolCalls, text: assistantText, finishReason };
  }

  // ── Non-streaming fallback ──────────────────────────────────────────────────

  /**
   * Same request through Obsidian's requestUrl, which ignores CORS. The whole
   * reply arrives at once instead of token by token.
   */
  private async completeWithoutStreaming(
    body: Record<string, unknown>,
    options: StreamOptions,
    onChunk: (chunk: StreamChunk) => void
  ): Promise<{ toolCalls: ToolCall[]; text: string; finishReason: string | null }> {
    let res;
    try {
      res = await requestUrl({
        url: `${this.baseUrl}/chat/completions`,
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ ...body, stream: false }),
        throw: false,
      });
    } catch (e) {
      onChunk({ type: 'error', error: `Connection failed: ${(e as Error).message}` });
      return { toolCalls: [], text: '', finishReason: 'error' };
    }

    // requestUrl cannot be cancelled; drop the reply if the user pressed Stop meanwhile
    if (options.signal?.aborted) {
      onChunk({ type: 'done' });
      return { toolCalls: [], text: '', finishReason: 'abort' };
    }
    if (res.status < 200 || res.status >= 300) {
      onChunk({ type: 'error', error: `Provider error ${res.status}: ${(res.text ?? '').slice(0, 300)}` });
      return { toolCalls: [], text: '', finishReason: 'error' };
    }

    const json = safeJson(res) as {
      choices?: Array<{
        message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> };
        finish_reason?: string | null;
      }>;
    } | null;
    const choice = json?.choices?.[0];
    if (!choice) {
      onChunk({ type: 'error', error: 'The server returned a reply in an unexpected format.' });
      return { toolCalls: [], text: '', finishReason: 'error' };
    }

    this.streamingBlocked = true;
    onChunk({ type: 'notice', content: STREAMING_BLOCKED_NOTICE });

    const text = typeof choice.message?.content === 'string' ? choice.message.content : '';
    if (text) onChunk({ type: 'token', content: text });

    const toolCalls: ToolCall[] = (choice.message?.tool_calls ?? [])
      .filter(tc => tc.function?.name)
      .map(tc => ({
        id: tc.id || `call_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        type: 'function' as const,
        function: { name: tc.function!.name!, arguments: tc.function!.arguments ?? '' },
      }));

    return { toolCalls, text, finishReason: choice.finish_reason ?? 'stop' };
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      h['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return h;
  }
}
