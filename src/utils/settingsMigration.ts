import type { EngramSettings } from '../types';

/** Bump when a new one-time migration step is added below. */
export const SETTINGS_VERSION = 7;

export interface MigrationResult {
  settings: EngramSettings;
  /** User-facing explanations of behaviour changes. Show once. */
  messages: string[];
  /** True when the stored version was older, so the result should be saved. */
  changed: boolean;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Turn whatever is stored in data.json into current settings.
 * Legacy-format fixes run on the RAW stored values, before defaults are merged
 * in. (Merging first hid them: defaults filled the very fields they checked.)
 */
export function migrateSettings(stored: unknown, defaults: EngramSettings): MigrationResult {
  const messages: string[] = [];
  const raw: Record<string, unknown> | null =
    stored && typeof stored === 'object' ? { ...(stored as Record<string, unknown>) } : null;

  if (raw) {
    // Old LlamaPluginSettings format
    if (raw.endpoint && !raw.providerBaseUrl) raw.providerBaseUrl = raw.endpoint;

    // Old scopeMode values
    if (raw.scopeMode === 'allow') raw.scopeMode = 'allowlist';
    else if (raw.scopeMode === 'block') raw.scopeMode = 'denylist';
  }

  const settings: EngramSettings = { ...clone(defaults), ...(raw ?? {}) };

  if (!Array.isArray(settings.personas) || settings.personas.length === 0) {
    settings.personas = clone(defaults.personas);
  }
  if (!settings.activePersonaId) settings.activePersonaId = 'default';
  if (!Array.isArray(settings.scopeFolders)) settings.scopeFolders = [];

  // Brand-new install: nothing to migrate
  if (!raw) {
    settings.settingsVersion = SETTINGS_VERSION;
    return { settings, messages, changed: false };
  }

  const from = typeof raw.settingsVersion === 'number' ? raw.settingsVersion : 0;

  // v2: one API key per provider. The old single key belongs to the provider
  // that was active when it was entered; it must not follow later provider switches.
  if (from < 2) {
    const keys: Record<string, string> = { ...(settings.providerApiKeys ?? {}) };
    const legacy = typeof raw.providerApiKey === 'string' ? raw.providerApiKey.trim() : '';
    if (legacy && !keys[settings.activeProviderId]) keys[settings.activeProviderId] = legacy;
    settings.providerApiKeys = keys;
    settings.providerApiKey = '';
  }

  // v3: temperature is no longer sent or stored; the model is remembered per provider
  if (from < 3) {
    delete (settings as unknown as Record<string, unknown>).temperature;
    const models: Record<string, string> = { ...(settings.providerModels ?? {}) };
    if (settings.model && !models[settings.activeProviderId]) models[settings.activeProviderId] = settings.model;
    settings.providerModels = models;
  }

  // v4: llama.cpp, Ollama and LM Studio became one "Local or custom server" entry.
  // The stored URL and API format already hold the user's choice; carry over key and model.
  if (from < 4) {
    const id = settings.activeProviderId;
    if (id.startsWith('local_')) {
      settings.activeProviderId = 'custom';
      const keys = { ...(settings.providerApiKeys ?? {}) };
      if (keys[id] && !keys.custom) keys.custom = keys[id];
      settings.providerApiKeys = keys;
    }
    const models = { ...(settings.providerModels ?? {}) };
    for (const key of Object.keys(models)) {
      if (!key.startsWith('local_')) continue;
      if (!models.custom && key === id) models.custom = models[key];
      delete models[key];
    }
    settings.providerModels = models;
  }

  // v5: the Groq preset was removed. Groq keeps working as a custom cloud API: the
  // stored URL stays, and its key and model move to the custom cloud entry.
  if (from < 5 && settings.activeProviderId === 'groq') {
    settings.activeProviderId = 'custom_cloud';
    const keys = { ...(settings.providerApiKeys ?? {}) };
    if (keys.groq && !keys.custom_cloud) keys.custom_cloud = keys.groq;
    delete keys.groq;
    settings.providerApiKeys = keys;
    const models = { ...(settings.providerModels ?? {}) };
    if (models.groq && !models.custom_cloud) models.custom_cloud = models.groq;
    delete models.groq;
    settings.providerModels = models;
  }

  // v6: removed settings. The memory file moved into the plugin folder (main.ts
  // copies the old vault file once), auto-extract was removed, and every
  // setting is always visible.
  if (from < 6) {
    const loose = settings as unknown as Record<string, unknown>;
    delete loose.memoryPath;
    delete loose.autoExtractMemory;
    delete loose.showAdvancedSettings;
  }

  // v7: semantic search was removed. Drop its stored settings.
  if (from < 7) {
    const loose = settings as unknown as Record<string, unknown>;
    for (const key of [
      'embedProvider',
      'embeddingModel',
      'ollamaEmbedEndpoint',
      'ollamaEmbedUrl',
      'ollamaEmbedModel',
      'openaiEmbedModel',
      'openaiEmbedApiKey',
      'customEmbedUrl',
      'customEmbedModel',
      'customEmbedApiKey',
    ]) {
      delete loose[key];
    }
  }

  settings.settingsVersion = SETTINGS_VERSION;
  return { settings, messages, changed: from < SETTINGS_VERSION };
}
