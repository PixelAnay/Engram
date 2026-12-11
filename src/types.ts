// ─── LLM Message Types ──────────────────────────────────────────────────────

export interface MessageContentPart {
  type: string;
  text?: string;
  image_url?: { url: string };
  [key: string]: unknown;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | MessageContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** Stripped before persistence — blobs only live for the duration of the API call */
  attachments?: { name: string; type: string; dataUrl?: string; content?: string }[];
  autoAttachedNotes?: string[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

// ─── Provider Types ──────────────────────────────────────────────────────────

export type ProviderType = 'openai_compat' | 'anthropic';
export type EditPermission = 'read_only' | 'read_append' | 'full_edit';
export type ScopeMode = 'all' | 'allowlist' | 'denylist';

export interface ProviderPreset {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  /** The user types the address (local server, or a cloud API that is not in the list). */
  editableUrl?: boolean;
  /** Where to create an API key (cloud providers only). */
  keyUrl?: string;
}

// ─── Persona Types ───────────────────────────────────────────────────────────

export interface Persona {
  id: string;
  name: string;
  systemPrompt: string;
}

// ─── Memory Types ────────────────────────────────────────────────────────────

export interface MemoryFact {
  section: string;
  fact: string;
}

// ─── Vault Index Types ───────────────────────────────────────────────────────

export interface NoteMetadata {
  path: string;
  title: string;
  tags: string[];
  frontmatter: Record<string, unknown>;
  mtime: number;
  wordCount: number;
  size: number;
}

// ─── Plugin Settings ─────────────────────────────────────────────────────────

export interface EngramSettings {
  // Active provider
  activeProviderId: string;
  providerType: ProviderType;
  providerBaseUrl: string;
  /** Legacy single key. Migrated into providerApiKeys; kept empty. */
  providerApiKey: string;
  /** API keys per provider preset id. A key is only ever sent to its own provider. */
  providerApiKeys?: Record<string, string>;
  /** Model of the active provider. */
  model: string;
  /** Address and API format the user typed for each editable provider, restored when switching back. */
  providerEndpoints?: Record<string, { baseUrl: string; type: ProviderType }>;
  /** Last chosen model per provider preset id, restored when switching back. */
  providerModels?: Record<string, string>;

  // Persona
  activePersonaId: string;
  personas: Persona[];

  // Memory
  memoryEnabled: boolean;
  maxMemoryTokens: number;

  // Vault scope
  scopeMode: ScopeMode;
  scopeFolders: string[];
  editPermission: EditPermission;

  // Embeddings
  ollamaEmbedEndpoint: string;
  embeddingModel: string;
  embedProvider?: 'none' | 'ollama' | 'openai' | 'custom';
  ollamaEmbedUrl?: string;
  ollamaEmbedModel?: string;
  openaiEmbedModel?: string;
  openaiEmbedApiKey?: string;
  customEmbedUrl?: string;
  customEmbedModel?: string;
  customEmbedApiKey?: string;

  /** Version of the settings schema; used for one-time migrations. */
  settingsVersion?: number;
}

// ─── Persisted Chat Session ───────────────────────────────────────────────────

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  /** Shown at the top of the chat history explorer. */
  pinned?: boolean;
  /** Schema version for forward-compatible migration. Current: 1 */
  schemaVersion?: number;
}

// ─── Stream / UI Event Types ──────────────────────────────────────────────────

export interface StreamChunk {
  type: 'token' | 'tool_start' | 'tool_end' | 'error' | 'done' | 'notice';
  /** Token text, or for 'notice' a short status note for the UI. */
  content?: string;
  toolName?: string;
  toolArgs?: string;
  toolResult?: string;
  error?: string;
}

export interface SearchResult {
  path: string;
  title: string;
  tags: string[];
  snippet?: string;
  score: number;
}

// ─── Legacy alias (keeps old imports working during transition) ──────────────
/** @deprecated Use EngramSettings */
export type LlamaPluginSettings = EngramSettings;
