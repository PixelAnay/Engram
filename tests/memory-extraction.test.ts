import { describe, it, expect, vi } from 'vitest';
import { migrateSettings, SETTINGS_VERSION } from '../src/utils/settingsMigration';
import { DEFAULT_SETTINGS } from '../src/settings';
import { collectSelectedFacts } from '../src/ui/MemoryReviewModal';
import { MemoryExtractor } from '../src/memory/MemoryExtractor';
import { makeEnv } from './helpers';

describe('settings migration', () => {
  it('drops the removed memory settings once', () => {
    const stored = { settingsVersion: 5, memoryPath: 'Intelligence/Memory.md', autoExtractMemory: true, showAdvancedSettings: true, model: 'x' };
    const first = migrateSettings(stored, DEFAULT_SETTINGS);
    for (const key of ['memoryPath', 'autoExtractMemory', 'showAdvancedSettings']) {
      expect(first.settings).not.toHaveProperty(key);
    }
    expect(first.settings.model).toBe('x');
    expect(first.settings.settingsVersion).toBe(SETTINGS_VERSION);
    expect(first.changed).toBe(true);
    expect(first.messages).toHaveLength(0);
  });

  it('new installs have none of the removed settings', () => {
    const r = migrateSettings(undefined, DEFAULT_SETTINGS);
    for (const key of ['memoryPath', 'autoExtractMemory', 'showAdvancedSettings']) {
      expect(r.settings).not.toHaveProperty(key);
    }
    expect(r.messages).toHaveLength(0);
    expect(r.settings.settingsVersion).toBe(SETTINGS_VERSION);
  });

  it('removed semantic search settings are dropped once', () => {
    const stored = {
      settingsVersion: 6,
      embeddingModel: 'nomic',
      ollamaEmbedEndpoint: 'http://h:1',
      embedProvider: 'ollama',
      ollamaEmbedUrl: 'http://h:2',
      ollamaEmbedModel: 'nomic-embed-text',
      openaiEmbedModel: 'text-embedding-3-small',
      openaiEmbedApiKey: 'sk-x',
      customEmbedUrl: 'http://h:3',
      customEmbedModel: 'custom',
      customEmbedApiKey: 'k',
    };
    const r = migrateSettings(stored, DEFAULT_SETTINGS);
    for (const key of Object.keys(stored).filter(k => k !== 'settingsVersion')) {
      expect(r.settings).not.toHaveProperty(key);
    }
    expect(r.settings.settingsVersion).toBe(SETTINGS_VERSION);
    expect(r.changed).toBe(true);
  });

  it('does not share default arrays between loads', () => {
    const a = migrateSettings({}, DEFAULT_SETTINGS).settings;
    a.personas.push({ id: 'z', name: 'z', systemPrompt: '' });
    expect(DEFAULT_SETTINGS.personas.some(p => p.id === 'z')).toBe(false);
  });
});

describe('review selection', () => {
  it('keeps only checked, non-empty, de-duplicated facts', () => {
    expect(collectSelectedFacts([
      { text: 'Likes tea', checked: true },
      { text: 'Hates rain', checked: false },
      { text: '  likes TEA ', checked: true },
      { text: '   ', checked: true },
      { text: 'Edited\nfact', checked: true },
    ])).toEqual(['Likes tea', 'Edited fact']);
  });
});

describe('MemoryExtractor', () => {
  const convo = [
    { role: 'user' as const, content: 'I moved to Berlin last month and I work as a nurse at the city hospital.' },
    { role: 'assistant' as const, content: 'That sounds like a big change, how are you finding Berlin so far overall?' },
  ];

  function extractorWith(env: Awaited<ReturnType<typeof makeEnv>>, reply: string, error?: string) {
    const factory: any = {
      activeSettings: { model: 'm' },
      provider: {
        stream: vi.fn(async (_m: any, _o: any, onChunk: (c: any) => void) => {
          if (error) onChunk({ type: 'error', error });
          return { text: reply, toolCalls: [], finishReason: 'stop' };
        }),
      },
    };
    return new MemoryExtractor(factory, env.mm);
  }

  it('extractCandidates returns facts and writes nothing', async () => {
    const seed = '# 💾 Stored Memories\n\n';
    const env = await makeEnv({ memory: seed });
    const ex = extractorWith(env, '["The user lives in Berlin.", "The user is a nurse."]');
    const c = await ex.extractCandidates(convo);
    expect(c).toEqual(['The user lives in Berlin.', 'The user is a nurse.']);
    expect(await env.readMemory()).toBe(seed);
  });

  it('a provider error is surfaced instead of looking like "nothing found"', async () => {
    const env = await makeEnv({ memory: '# 💾 Stored Memories\n\n' });
    const ex = extractorWith(env, '', 'Provider error 401');
    await expect(ex.extractCandidates(convo)).rejects.toThrow('401');
  });

});
