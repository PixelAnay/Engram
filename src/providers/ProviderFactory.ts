/**
 * providers/ProviderFactory.ts
 *
 * Creates the right AIProvider from settings.
 * Also owns the turn-running loop (tool calls, multi-depth) that was
 * previously in LLMClient, now decoupled from any one provider.
 */

import type { AIProvider, StreamOptions } from './types';
import type { ChatMessage, StreamChunk, ToolCall, EngramSettings } from '../types';
import type { ToolExecutor } from '../tools';
import { OpenAIProvider } from './OpenAIProvider';
import { AnthropicProvider } from './AnthropicProvider';
import { PROVIDER_PRESETS } from '../settings';
import { TOOL_DEFINITIONS } from '../tools';
import { getProviderApiKey } from '../utils/apiKeys';
import { MAX_TOOL_CALL_DEPTH, MAX_OUTPUT_TOKENS } from '../constants';

/** What runTurn yields: the working message list, plus an error if the turn failed. */
export interface TurnResult {
  messages: ChatMessage[];
  /** Set when the turn ended because of an error. The failed reply is NOT in `messages`. */
  error?: string;
}

export class ProviderFactory {
  private settings: EngramSettings;
  /** Controller of the turn that is running right now (null when idle). */
  private abortController: AbortController | null = null;
  private _provider: AIProvider | null = null;

  constructor(settings: EngramSettings) {
    this.settings = settings;
  }

  updateSettings(settings: EngramSettings): void {
    this.settings = settings;
    this._provider = null; // invalidate cached provider
  }

  get activeSettings(): EngramSettings {
    return this.settings;
  }

  get provider(): AIProvider {
    if (!this._provider) {
      this._provider = this.create();
    }
    return this._provider;
  }

  private create(): AIProvider {
    const { providerType, providerBaseUrl, activeProviderId } = this.settings;

    // Find the preset to get the correct base URL if not overridden
    const preset = PROVIDER_PRESETS.find(p => p.id === activeProviderId);
    const baseUrl = providerBaseUrl || preset?.baseUrl || 'http://localhost:8080';
    // Only the key stored for THIS provider is ever used
    const apiKey = getProviderApiKey(this.settings);

    if (providerType === 'anthropic') {
      return new AnthropicProvider(baseUrl, apiKey);
    }

    // Default: OpenAI-compatible
    const label = preset?.label ?? 'AI';
    return new OpenAIProvider(label, baseUrl, apiKey);
  }

  /** Abort the turn that is currently running (no effect when idle). */
  abort(): void {
    this.abortController?.abort();
  }

  async healthCheck(): Promise<string> {
    const status = await this.provider.healthCheck(this.settings.model || undefined);
    return status.modelFound === false ? `${status.model} (not in server's model list)` : status.model;
  }

  /** Chat models offered by the configured provider. Throws a readable error on failure. */
  async listModels(): Promise<string[]> {
    return this.provider.listModels();
  }

  /**
   * Run a full conversation turn, handling tool calls up to maxDepth.
   * Yields the working message list when the turn ends. A turn that fails
   * yields `error` and never includes an empty assistant message.
   */
  async *runTurn(
    messages: ChatMessage[],
    toolExecutor: ToolExecutor,
    onChunk: (chunk: StreamChunk) => void
  ): AsyncGenerator<TurnResult> {
    const workingMessages: ChatMessage[] = [...messages];
    let depth = 0;
    const maxDepth = MAX_TOOL_CALL_DEPTH;

    // Each turn owns its controller. A late-finishing old turn can never clear or
    // abort the controller of a newer turn.
    const controller = new AbortController();
    this.abortController = controller;

    let lastError = '';
    const tap = (chunk: StreamChunk) => {
      if (chunk.type === 'error') lastError = chunk.error ?? 'Unknown error';
      onChunk(chunk);
    };

    try {
      while (depth < maxDepth) {
        if (controller.signal.aborted) {
          onChunk({ type: 'done' });
          yield { messages: workingMessages };
          return;
        }

        const useNative = this.provider.supportsTools;

        const streamOptions: StreamOptions = {
          model: this.settings.model || '',
          signal: controller.signal,
          ...(useNative ? { tools: TOOL_DEFINITIONS, toolChoice: 'auto' } : {}),
        };

        // One explicit reply limit for every provider (required by Anthropic).
        // Not derived from the context window: that is the INPUT size.
        streamOptions.maxTokens = MAX_OUTPUT_TOKENS;

        let result: { toolCalls: ToolCall[]; text: string; finishReason: string | null };

        try {
          result = await this.provider.stream(workingMessages, streamOptions, tap);
        } catch (e) {
          const error = `Unexpected error: ${(e as Error).message}`;
          onChunk({ type: 'error', error });
          onChunk({ type: 'done' });
          yield { messages: workingMessages, error };
          return;
        }

        const { toolCalls, text: assistantText, finishReason } = result;

        // The provider already reported the details through the error chunk.
        // Do NOT store an assistant message for a failed request.
        if (finishReason === 'error') {
          onChunk({ type: 'done' });
          yield { messages: workingMessages, error: lastError || 'The request failed.' };
          return;
        }

        const aborted = finishReason === 'abort' || controller.signal.aborted;

        // A reply with neither text nor tool calls is a failure, not a message
        if (!aborted && !assistantText.trim() && toolCalls.length === 0) {
          const error = 'The model returned an empty reply. Try again, or pick a different model.';
          onChunk({ type: 'error', error });
          onChunk({ type: 'done' });
          yield { messages: workingMessages, error };
          return;
        }

        // Keep partial text from a stopped reply; never store an empty assistant message
        if (assistantText.trim() || (!aborted && toolCalls.length > 0)) {
          const assistantMsg: ChatMessage = {
            role: 'assistant',
            content: assistantText || '',
            ...(!aborted && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          };
          workingMessages.push(assistantMsg);
        }

        // No tool calls, or stopped by the user → done
        if (aborted || toolCalls.length === 0) {
          onChunk({ type: 'done' });
          yield { messages: workingMessages };
          return;
        }

        // Execute tools
        for (const tc of toolCalls) {
          // Check aborted during tool calls execution
          if (controller.signal.aborted) {
            // Give every remaining call an answer so the history stays valid
            workingMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.function.name,
              content: 'Cancelled: the user stopped this turn before the tool ran.',
            });
            continue;
          }

          onChunk({ type: 'tool_start', toolName: tc.function.name, toolArgs: tc.function.arguments });
          const toolResult = await toolExecutor.execute(tc.function.name, tc.function.arguments);
          onChunk({ type: 'tool_end', toolName: tc.function.name, toolResult });

          workingMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.function.name,
            content: toolResult,
          });
        }

        if (controller.signal.aborted) {
          onChunk({ type: 'done' });
          yield { messages: workingMessages };
          return;
        }

        depth++;
      }

      const error = `Max tool call depth (${maxDepth}) reached. Stopping.`;
      onChunk({ type: 'error', error });
      onChunk({ type: 'done' });
      yield { messages: workingMessages, error };
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }
}
