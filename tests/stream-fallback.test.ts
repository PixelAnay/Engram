import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('obsidian', async (orig) => ({ ...(await orig() as any), requestUrl: vi.fn() }));

import { requestUrl } from 'obsidian';
import { OpenAIProvider } from '../src/providers/OpenAIProvider';
import { AnthropicProvider } from '../src/providers/AnthropicProvider';
import type { StreamChunk } from '../src/types';

const mockRequest = requestUrl as unknown as ReturnType<typeof vi.fn>;
const blockedFetch = () => vi.fn(async () => { throw new TypeError('Failed to fetch'); });
const msgs = [{ role: 'user' as const, content: 'hi' }];

afterEach(() => { vi.unstubAllGlobals(); mockRequest.mockReset(); });

describe('OpenAI-compatible: fetch blocked by CORS', () => {
  it('retries without streaming, returns the reply and emits a notice', async () => {
    const fetchMock = blockedFetch();
    vi.stubGlobal('fetch', fetchMock);
    mockRequest.mockResolvedValue({
      status: 200,
      json: { choices: [{ message: { content: 'hello there' }, finish_reason: 'stop' }] },
    });
    const chunks: StreamChunk[] = [];
    const p = new OpenAIProvider('x', 'http://192.168.1.3:8888/v1', 'k');
    const r = await p.stream(msgs, { model: 'm' }, c => chunks.push(c));

    expect(r).toMatchObject({ text: 'hello there', finishReason: 'stop', toolCalls: [] });
    expect(chunks.map(c => c.type)).toEqual(['notice', 'token']);
    const req = mockRequest.mock.calls[0][0];
    expect(req.url).toBe('http://192.168.1.3:8888/v1/chat/completions');
    expect(req.method).toBe('POST');
    expect(JSON.parse(req.body).stream).toBe(false);
    expect(req.headers.Authorization).toBe('Bearer k');
  });

  it('passes tool calls through and skips fetch on later turns', async () => {
    const fetchMock = blockedFetch();
    vi.stubGlobal('fetch', fetchMock);
    mockRequest.mockResolvedValue({
      status: 200,
      json: { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'read_note', arguments: '{"path":"a"}' } }] }, finish_reason: 'tool_calls' }] },
    });
    const p = new OpenAIProvider('x', 'http://h/v1', '');
    const r = await p.stream(msgs, { model: 'm' }, () => {});
    expect(r.toolCalls).toEqual([{ id: 'c1', type: 'function', function: { name: 'read_note', arguments: '{"path":"a"}' } }]);
    await p.stream(msgs, { model: 'm' }, () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('reports the real error when the fallback is rejected too', async () => {
    vi.stubGlobal('fetch', blockedFetch());
    mockRequest.mockResolvedValue({ status: 401, text: 'bad key', json: {} });
    const chunks: StreamChunk[] = [];
    const r = await new OpenAIProvider('x', 'http://h/v1', 'k').stream(msgs, { model: 'm' }, c => chunks.push(c));
    expect(r.finishReason).toBe('error');
    expect(chunks).toEqual([{ type: 'error', error: 'Provider error 401: bad key' }]);
  });

  it('does not fall back when the user aborted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }));
    const r = await new OpenAIProvider('x', 'http://h/v1', '').stream(msgs, { model: 'm' }, () => {});
    expect(r.finishReason).toBe('abort');
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe('Anthropic: fetch blocked by CORS', () => {
  it('retries without streaming and converts tool_use blocks', async () => {
    vi.stubGlobal('fetch', blockedFetch());
    mockRequest.mockResolvedValue({
      status: 200,
      json: { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'read_note', input: { path: 'a' } }], stop_reason: 'tool_use' },
    });
    const chunks: StreamChunk[] = [];
    const r = await new AnthropicProvider('http://h', 'k').stream(msgs, { model: 'm', maxTokens: 50 }, c => chunks.push(c));

    expect(r.text).toBe('ok');
    expect(r.finishReason).toBe('tool_calls');
    expect(r.toolCalls).toEqual([{ id: 't1', type: 'function', function: { name: 'read_note', arguments: '{"path":"a"}' } }]);
    expect(chunks.map(c => c.type)).toEqual(['notice', 'token']);
    const req = mockRequest.mock.calls[0][0];
    expect(req.url).toBe('http://h/v1/messages');
    expect(JSON.parse(req.body)).toMatchObject({ stream: false, max_tokens: 50 });
    expect(req.headers['x-api-key']).toBe('k');
  });
});
