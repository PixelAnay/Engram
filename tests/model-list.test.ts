import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async (orig) => {
  const actual: any = await orig();
  return { ...actual, requestUrl: vi.fn() };
});

import { requestUrl } from 'obsidian';
import { normalizeModelIds, isChatModel, describeHttpError } from '../src/providers/modelList';
import { OpenAIProvider } from '../src/providers/OpenAIProvider';
import { AnthropicProvider } from '../src/providers/AnthropicProvider';
import { migrateSettings, SETTINGS_VERSION } from '../src/utils/settingsMigration';
import { DEFAULT_SETTINGS, PROVIDER_PRESETS } from '../src/settings';
import { isPrivateHost } from '../src/utils/hostUtils';

const mockRequest = requestUrl as unknown as ReturnType<typeof vi.fn>;

describe('normalizeModelIds', () => {
  it('drops embedding, speech, image and moderation models', () => {
    expect(normalizeModelIds([
      'gpt-4o', 'text-embedding-3-small', 'whisper-1', 'tts-1', 'dall-e-3',
      'omni-moderation-latest', 'nomic-embed-text:latest', 'llama3.2:latest',
    ])).toEqual(['gpt-4o', 'llama3.2:latest']);
  });

  it('strips the Gemini "models/" prefix, dedupes, ignores junk and sorts', () => {
    expect(normalizeModelIds(['models/gemini-2.5-flash', 'gemini-2.5-flash', 'b', 'A', null, 42, ' '])).toEqual(
      ['A', 'b', 'gemini-2.5-flash']
    );
  });

  it('keeps ordinary chat models', () => {
    for (const id of ['claude-sonnet-4-5', 'deepseek-chat', 'mistral-large-latest', 'openai/gpt-4o', 'qwen2.5:7b']) {
      expect(isChatModel(id)).toBe(true);
    }
  });

  it('explains auth and URL errors', () => {
    expect(describeHttpError(401, { error: { message: 'Invalid key' } })).toBe('Invalid key Check the API key.');
    expect(describeHttpError(404, null)).toBe('HTTP 404 Check the base URL.');
    expect(describeHttpError(500, { error: 'boom' })).toBe('boom');
  });
});

describe('OpenAI-compatible listModels', () => {
  beforeEach(() => mockRequest.mockReset());

  it('GETs /models with the key and returns cleaned IDs', async () => {
    mockRequest.mockResolvedValue({ status: 200, json: { data: [{ id: 'gpt-4o' }, { id: 'text-embedding-3-large' }] } });
    const models = await new OpenAIProvider('x', 'https://api.openai.com/v1/', 'sk-1').listModels();
    expect(models).toEqual(['gpt-4o']);
    const req = mockRequest.mock.calls[0][0];
    expect(req.url).toBe('https://api.openai.com/v1/models');
    expect(req.method).toBe('GET');
    expect(req.headers.Authorization).toBe('Bearer sk-1');
  });

  it('sends no Authorization header without a key (local servers)', async () => {
    mockRequest.mockResolvedValue({ status: 200, json: { data: [{ id: 'local-model' }] } });
    await new OpenAIProvider('x', 'http://localhost:8080', '').listModels();
    expect(mockRequest.mock.calls[0][0].headers.Authorization).toBeUndefined();
  });

  it('throws a readable error on a rejected key', async () => {
    mockRequest.mockResolvedValue({ status: 401, json: { error: { message: 'Incorrect API key' } } });
    await expect(new OpenAIProvider('x', 'https://h/v1', 'bad').listModels()).rejects.toThrow('Incorrect API key Check the API key.');
  });


  it('throws when the reply is not a model list (wrong base URL)', async () => {
    mockRequest.mockResolvedValue({ status: 200, get json() { throw new SyntaxError('not json'); } });
    await expect(new OpenAIProvider('x', 'http://h', '').listModels()).rejects.toThrow('did not return a model list');
  });
});

// Separate block: Vitest reports a throwing mock as a test failure after mockReset()
describe('OpenAI-compatible listModels, server down', () => {
  it('throws a readable error when the server is unreachable', async () => {
    mockRequest.mockImplementation(async () => { throw new Error('net::ERR_CONNECTION_REFUSED'); });
    await expect(new OpenAIProvider('x', 'http://localhost:1234/v1', '').listModels()).rejects.toThrow(
      'Could not reach http://localhost:1234/v1: net::ERR_CONNECTION_REFUSED'
    );
  });
});

describe('Anthropic listModels', () => {
  beforeEach(() => mockRequest.mockReset());

  it('reads the real /v1/models endpoint and follows pagination', async () => {
    mockRequest
      .mockResolvedValueOnce({ status: 200, json: { data: [{ id: 'claude-b' }], has_more: true, last_id: 'claude-b' } })
      .mockResolvedValueOnce({ status: 200, json: { data: [{ id: 'claude-a' }], has_more: false, last_id: 'claude-a' } });
    const models = await new AnthropicProvider('https://api.anthropic.com', 'k').listModels();
    expect(models).toEqual(['claude-a', 'claude-b']);
    const urls = mockRequest.mock.calls.map(c => c[0].url);
    expect(urls[0]).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(urls[1]).toBe('https://api.anthropic.com/v1/models?limit=1000&after_id=claude-b');
    expect(mockRequest.mock.calls[0][0].headers['x-api-key']).toBe('k');
  });

  it('throws on an invalid key instead of returning a made-up list', async () => {
    mockRequest.mockResolvedValue({ status: 401, json: { error: { message: 'invalid x-api-key' } } });
    await expect(new AnthropicProvider('https://api.anthropic.com', 'bad').listModels()).rejects.toThrow('invalid x-api-key');
  });
});

describe('settings migration v3', () => {
  it('removes temperature and remembers the current model for the active provider', () => {
    const r = migrateSettings(
      { settingsVersion: 2, activeProviderId: 'openai', model: 'gpt-4o', temperature: 0.9 },
      DEFAULT_SETTINGS
    );
    expect(r.settings).not.toHaveProperty('temperature');
    expect(r.settings.providerModels).toEqual({ openai: 'gpt-4o' });
    expect(r.settings.settingsVersion).toBe(SETTINGS_VERSION);
    expect(r.changed).toBe(true);
  });

  it('new installs have no temperature setting', () => {
    expect(DEFAULT_SETTINGS).not.toHaveProperty('temperature');
    expect(migrateSettings(undefined, DEFAULT_SETTINGS).settings).not.toHaveProperty('temperature');
  });
});

describe('settings migration v4 (local servers merged)', () => {
  it('moves a local_ollama user to the custom entry and keeps URL and model', () => {
    const r = migrateSettings(
      {
        settingsVersion: 3, activeProviderId: 'local_ollama', providerType: 'openai_compat',
        providerBaseUrl: 'http://localhost:11434/v1', model: 'llama3',
        providerModels: { local_ollama: 'llama3', openai: 'gpt-4o' },
        providerApiKeys: { local_ollama: 'k', openai: 'sk' },
      },
      DEFAULT_SETTINGS
    );
    expect(r.settings.activeProviderId).toBe('custom');
    expect(r.settings.providerBaseUrl).toBe('http://localhost:11434/v1');
    expect(r.settings.model).toBe('llama3');
    expect(r.settings.providerModels).toEqual({ custom: 'llama3', openai: 'gpt-4o' });
    expect(r.settings.providerApiKeys).toMatchObject({ custom: 'k', openai: 'sk' });
  });

  it('leaves cloud users alone', () => {
    const r = migrateSettings({ settingsVersion: 3, activeProviderId: 'openai', model: 'gpt-4o' }, DEFAULT_SETTINGS);
    expect(r.settings.activeProviderId).toBe('openai');
  });

  it('offers one local/custom entry and no per-server local presets', () => {
    expect(PROVIDER_PRESETS.filter(p => p.id.startsWith('local_'))).toEqual([]);
    expect(PROVIDER_PRESETS[0].id).toBe('custom');
    expect(DEFAULT_SETTINGS.activeProviderId).toBe('custom');
  });

  it('recognises local and LAN hosts', () => {
    expect(isPrivateHost('http://localhost:8080')).toBe(true);
    expect(isPrivateHost('http://192.168.1.3:8888/v1')).toBe(true);
    expect(isPrivateHost('https://api.openai.com/v1')).toBe(false);
    expect(isPrivateHost('')).toBe(false);
  });
});
describe('settings migration v5 (Groq preset removed)', () => {
  it('keeps a Groq user working as a custom cloud API with the same URL, key and model', () => {
    const r = migrateSettings(
      {
        settingsVersion: 4, activeProviderId: 'groq', providerBaseUrl: 'https://api.groq.com/openai/v1',
        model: 'llama-x', providerApiKeys: { groq: 'gsk' }, providerModels: { groq: 'llama-x' },
      },
      DEFAULT_SETTINGS
    );
    expect(r.settings.activeProviderId).toBe('custom_cloud');
    expect(r.settings.providerBaseUrl).toBe('https://api.groq.com/openai/v1');
    expect(r.settings.providerApiKeys).toEqual({ custom_cloud: 'gsk' });
    expect(r.settings.providerModels).toEqual({ custom_cloud: 'llama-x' });
  });

  it('offers a separate custom cloud entry next to the local one', () => {
    const ids = PROVIDER_PRESETS.filter(p => p.editableUrl).map(p => p.id);
    expect(ids).toEqual(['custom', 'custom_cloud']);
  });

  it('no Groq preset remains', () => {
    expect(PROVIDER_PRESETS.some(p => p.id === 'groq')).toBe(false);
  });
});