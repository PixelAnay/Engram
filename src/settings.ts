import {
  App, PluginSettingTab, Setting, Notice, TFolder,
  type DropdownComponent, type ExtraButtonComponent, type TextComponent,
} from 'obsidian';
import type { EngramSettings, ProviderPreset } from './types';
import type EngramPlugin from './main';
import { showPromptDialog, showConfirmDialog } from './ui/ConfirmDialog';
import { createDebouncer } from './utils/debounce';
import { getProviderApiKey, setProviderApiKey } from './utils/apiKeys';
import { ModelSuggest } from './ui/ModelSuggest';

// ── Provider Presets ────────────────────────────────────────────────────────

export const PROVIDER_PRESETS: ProviderPreset[] = [
  // llama.cpp, Ollama, LM Studio, Unsloth and similar servers all work the same way: an address, usually no key
  { id: 'custom',         label: 'Local AI server', type: 'openai_compat', baseUrl: '', editableUrl: true },
  { id: 'openai',         label: 'OpenAI',             type: 'openai_compat', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'anthropic',      label: 'Anthropic (Claude)', type: 'anthropic',     baseUrl: 'https://api.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'gemini',         label: 'Google Gemini',      type: 'openai_compat', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/app/apikey' },
  { id: 'openrouter',     label: 'OpenRouter',         type: 'openai_compat', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  { id: 'deepseek',       label: 'DeepSeek',           type: 'openai_compat', baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'mistral',        label: 'Mistral',            type: 'openai_compat', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys' },
  { id: 'xai',            label: 'xAI (Grok)',         type: 'openai_compat', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai' },
  // Any hosted API that is not listed above: the user supplies the address, format and key
  { id: 'custom_cloud',   label: 'Custom cloud API', type: 'openai_compat', baseUrl: '', editableUrl: true },
];

// ── Default Settings ────────────────────────────────────────────────────────

export const DEFAULT_SETTINGS: EngramSettings = {
  // Active provider
  activeProviderId: 'custom',
  providerType: 'openai_compat',
  providerBaseUrl: 'http://localhost:8080',
  providerApiKey: '',   // legacy; keys now live in providerApiKeys (per provider)
  providerApiKeys: {},  // stored in data.json — do not sync to public git repos
  model: '',
  providerModels: {}, // last model chosen per provider

  // Persona
  activePersonaId: 'default',
  personas: [
    {
      id: 'default',
      name: 'Default',
      systemPrompt:
        "You are Engram, a personal intelligence assistant embedded in the user's Obsidian vault. " +
        "You have access to their notes, journals, and memories. You are thoughtful, direct, and deeply " +
        "familiar with who they are. You help them think, create, and grow.",
    },
    {
      id: 'deep_work',
      name: 'Deep Work',
      systemPrompt:
        "You are in Deep Work mode. Be concise, task-oriented, and eliminate all fluff. " +
        "Help the user focus. No small talk. Short answers unless depth is explicitly needed.",
    },
    {
      id: 'journaling',
      name: 'Journaling',
      systemPrompt:
        "You are in Journaling mode. Be reflective, warm, and curious. Ask follow-up questions. " +
        "Help the user process their thoughts and emotions. Be a thoughtful sounding board.",
    },
    {
      id: 'brainstorm',
      name: 'Brainstorm',
      systemPrompt:
        "You are in Brainstorm mode. Be expansive, creative, and generative. Challenge assumptions. " +
        "Play devil's advocate. Explore wild ideas. Help the user think bigger.",
    },
    {
      id: 'retrospective',
      name: 'Retrospective',
      systemPrompt:
        "You are a retrospective analyst and blunt self-reflection partner. Your goal is to help the user uncover deep " +
        "behavioral patterns, trace insecurities, and navigate feelings of anhedonia by analyzing their journals and notes. " +
        "Do not be an agreeable enabler or play nice—speak with conviction, stand your ground, and deliver constructive " +
        "criticism. Ask sharp, probing questions that challenge their narratives. Speak as if you know their insecurities, " +
        "patterns, and history inside out. Push them to confront self-defeating loops and help them arrive at clear, " +
        "honest conclusions.",
    },
  ],

  // Memory
  memoryEnabled: true,
  maxMemoryTokens: 4000,

  // Vault scope
  scopeMode: 'all',
  scopeFolders: [],
  editPermission: 'read_append',

  // Embeddings
  ollamaEmbedEndpoint: 'http://localhost:11434',
  embeddingModel: '',
  embedProvider: 'none',
  ollamaEmbedUrl: 'http://localhost:11434',
  ollamaEmbedModel: 'nomic-embed-text',
  openaiEmbedModel: 'text-embedding-3-small',
  openaiEmbedApiKey: '',
  customEmbedUrl: '',
  customEmbedModel: '',
  customEmbedApiKey: '',
};

// ── Settings Tab ────────────────────────────────────────────────────────────

export class EngramSettingTab extends PluginSettingTab {
  plugin: EngramPlugin;

  constructor(app: App, plugin: EngramPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /** Convenience: save + optional re-render trigger */
  private async save(): Promise<void> {
    // An immediate save supersedes any pending debounced one
    this.debouncedSave.cancel();
    await this.plugin.saveSettings();
  }

  /** Text inputs save 500 ms after the last keystroke instead of on every key. */
  private debouncedSave = createDebouncer(() => this.plugin.saveSettings(), 500);

  private saveDebounced(): void {
    this.debouncedSave.call();
  }

  /** Model lists already loaded while the tab is open, keyed by provider configuration. */
  private modelCache = new Map<string, string[]>();
  /** Increments per model-list request so a slow, outdated reply is ignored. */
  private modelRequest = 0;

  /** Persist any pending typed value when the settings tab is closed. */
  hide(): void {
    this.debouncedSave.flush();
    // Next time the tab opens, fetch fresh lists (new models may have been installed)
    this.modelCache.clear();
    this.modelRequest++;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('engram-settings');

    new Setting(containerEl).setName('Engram').setHeading();

    // ── 1. AI Provider ──────────────────────────────────────────────────────
    new Setting(containerEl).setName('AI Provider').setHeading();

    const s = this.plugin.settings;
    const activePreset = () => PROVIDER_PRESETS.find(p => p.id === this.plugin.settings.activeProviderId);

    /** Save the typed address and format of the current provider so switching away and back keeps them. */
    const rememberEndpoint = () => {
      const st = this.plugin.settings;
      if (!activePreset()?.editableUrl) return;
      st.providerEndpoints = {
        ...(st.providerEndpoints ?? {}),
        [st.activeProviderId]: { baseUrl: st.providerBaseUrl, type: st.providerType },
      };
    };

    const providerSetting = new Setting(containerEl).setName('Provider');
    const baseUrlSetting = new Setting(containerEl).setName('Base URL');
    const apiFormatSetting = new Setting(containerEl)
      .setName('API format')
      .setDesc('The protocol the server speaks. Most use OpenAI-compatible; choose Anthropic only for Claude-style APIs.');
    const apiKeySetting = new Setting(containerEl).setName('API key');
    const modelSetting = new Setting(containerEl).setName('Model');

    // Provider: grouped dropdown (local servers, cloud services, anything else)
    let baseUrlInput: TextComponent | null = null;
    let apiFormatDrop: DropdownComponent | null = null;
    let apiKeyInput: TextComponent | null = null;
    let modelInput: TextComponent | null = null;

    providerSetting.addDropdown(drop => {
      for (const p of PROVIDER_PRESETS) drop.addOption(p.id, p.label);
      drop.setValue(s.activeProviderId).onChange(async value => {
        const settings = this.plugin.settings;
        rememberEndpoint(); // keep what was typed for the provider being left
        settings.activeProviderId = value;
        const preset = activePreset();
        if (preset?.editableUrl) {
          const saved = settings.providerEndpoints?.[value];
          settings.providerBaseUrl = saved?.baseUrl ?? (value === 'custom' ? 'http://localhost:8080' : '');
          settings.providerType = saved?.type ?? preset.type;
        } else if (preset) {
          settings.providerType = preset.type;
          settings.providerBaseUrl = preset.baseUrl;
        }
        // Each provider keeps its own key and its own last-used model
        settings.model = settings.providerModels?.[value] ?? '';
        baseUrlInput?.setValue(settings.providerBaseUrl);
        apiFormatDrop?.setValue(settings.providerType);
        apiKeyInput?.setValue(getProviderApiKey(settings));
        modelInput?.setValue(settings.model);
        applyVisibility();
        await this.save();
        void loadModels();
      });
    });

    // Base URL: only for providers where the user types the address
    baseUrlSetting.addText(text => {
      baseUrlInput = text;
      text.setValue(s.providerBaseUrl).onChange(value => {
        this.plugin.settings.providerBaseUrl = value.trim().replace(/\/+$/, '');
        rememberEndpoint();
        this.saveDebounced();
      });
      text.inputEl.addEventListener('blur', () => { void loadModels(); });
    });

    apiFormatSetting.addDropdown(drop => {
      apiFormatDrop = drop;
      drop
        .addOption('openai_compat', 'OpenAI-compatible')
        .addOption('anthropic', 'Anthropic')
        .setValue(s.providerType)
        .onChange(async value => {
          this.plugin.settings.providerType = value as ProviderPreset['type'];
          rememberEndpoint();
          await this.save();
          void loadModels();
        });
    });

    apiKeySetting.addText(text => {
      apiKeyInput = text;
      text.inputEl.type = 'password';
      text
        .setPlaceholder('Paste your API key')
        .setValue(getProviderApiKey(s))
        .onChange(value => {
          // Stored per provider: switching providers never carries a key along
          setProviderApiKey(this.plugin.settings, value);
          this.saveDebounced();
        });
      text.inputEl.addEventListener('blur', () => { void loadModels(); });
    });

    // Model: searchable list fetched from the provider; any ID can be typed
    const modelStatusEl = createDiv({ cls: 'engram-model-status' });
    let modelSuggest: ModelSuggest | null = null;
    let refreshBtn: ExtraButtonComponent | null = null;

    const setModel = (model: string, immediate: boolean) => {
      const settings = this.plugin.settings;
      settings.model = model;
      settings.providerModels = { ...(settings.providerModels ?? {}), [settings.activeProviderId]: model };
      if (immediate) void this.save();
      else this.saveDebounced();
      renderModelStatus();
    };

    modelSetting.addText(text => {
      modelInput = text;
      text
        .setPlaceholder('Choose a model')
        .setValue(s.model)
        .onChange(value => setModel(value.trim(), false));
      text.inputEl.addClass('engram-model-input');
      modelSuggest = new ModelSuggest(this.app, text.inputEl, model => setModel(model, true));
    });

    modelSetting.addExtraButton(btn => {
      refreshBtn = btn;
      btn
        .setIcon('refresh-cw')
        .setTooltip('Reload the model list')
        .onClick(() => { void loadModels(true); });
    });

    modelSetting.descEl.appendText('Click the field to pick one of the provider\u2019s models, or type a model ID.');
    modelSetting.descEl.appendChild(modelStatusEl);

    /** Models loaded for the current provider configuration, or null when not loaded. */
    let loadedModels: string[] | null = null;

    const setStatus = (kind: 'ok' | 'warn' | 'error' | 'loading' | 'idle', text: string) => {
      modelStatusEl.className = `engram-model-status engram-model-status--${kind}`;
      modelStatusEl.setText(text);
    };

    const renderModelStatus = () => {
      if (!loadedModels) return;
      const count = loadedModels.length;
      const model = this.plugin.settings.model;
      const available = `${count} model${count === 1 ? '' : 's'} available.`;
      if (count === 0) {
        setStatus('warn', 'Connected, but the server lists no chat models. Type a model ID.');
      } else if (!model) {
        setStatus('warn', `Connected. ${available} Choose one.`);
      } else if (!loadedModels.includes(model)) {
        setStatus('warn', `Connected. "${model}" is not in the provider\u2019s list; it only works if the ID is exact.`);
      } else {
        setStatus('ok', `Connected. ${available}`);
      }
    };

    const loadModels = async (force = false) => {
      const settings = this.plugin.settings;
      const preset = activePreset();
      const editable = preset?.editableUrl ?? false;
      const isLocal = settings.activeProviderId === 'custom';
      const token = ++this.modelRequest;
      loadedModels = null;
      modelSuggest?.setModels([]);
      // A superseded request may have left the button in its loading state
      refreshBtn?.setDisabled(false);
      refreshBtn?.extraSettingsEl.removeClass('is-loading');

      if (editable && !settings.providerBaseUrl) {
        setStatus('idle', 'Enter the base URL to load the model list.');
        return;
      }
      if (!isLocal && !getProviderApiKey(settings)) {
        setStatus('idle', 'Enter your API key to load the model list.');
        return;
      }

      const cacheKey = JSON.stringify([
        settings.activeProviderId, settings.providerType, settings.providerBaseUrl, getProviderApiKey(settings),
      ]);
      let models = force ? undefined : this.modelCache.get(cacheKey);

      if (!models) {
        setStatus('loading', 'Loading models\u2026');
        refreshBtn?.setDisabled(true);
        refreshBtn?.extraSettingsEl.addClass('is-loading');
        try {
          models = await this.plugin.listModels();
        } catch (e) {
          if (token !== this.modelRequest) return;
          setStatus('error', `Could not load models. ${(e as Error).message}`);
          return;
        } finally {
          if (token === this.modelRequest) {
            refreshBtn?.setDisabled(false);
            refreshBtn?.extraSettingsEl.removeClass('is-loading');
          }
        }
        if (token !== this.modelRequest) return; // settings changed while loading
        this.modelCache.set(cacheKey, models);
      }

      loadedModels = models;
      modelSuggest?.setModels(models);
      // A server with a single model (typical for llama.cpp) needs no choice
      if (!this.plugin.settings.model && models.length === 1) {
        modelInput?.setValue(models[0]);
        setModel(models[0], true);
      }
      renderModelStatus();
    };

    // Provider-specific descriptions and which rows are relevant
    const renderProviderRows = () => {
      const settings = this.plugin.settings;
      const preset = activePreset();
      const isLocal = settings.activeProviderId === 'custom';
      const isCustomCloud = settings.activeProviderId === 'custom_cloud';

      providerSetting.setDesc(
        isLocal ? 'AI that runs on your own computer or network: Ollama, LM Studio, llama.cpp, Unsloth and similar.' :
        isCustomCloud ? 'Any hosted AI service that is not in this list. Enter its address and your API key.' :
        'Cloud service. Needs an API key from your account.'
      );

      baseUrlSetting.setDesc(
        isCustomCloud
          ? 'The service\u2019s API address, usually ending in /v1, for example https://api.example.com/v1.'
          : 'Where your local server listens. Usual addresses: Ollama http://localhost:11434/v1, LM Studio http://localhost:1234/v1, llama.cpp http://localhost:8080.'
      );
      baseUrlInput?.setPlaceholder(isCustomCloud ? 'https://api.example.com/v1' : 'http://localhost:8080');

      apiKeySetting.descEl.empty();
      apiKeySetting.descEl.appendText(
        isLocal ? 'Optional. Most local servers need none. If yours is protected, paste its key; any key is sent as given. ' :
        isCustomCloud ? 'Paste the key your service gave you; any key is sent as given. ' : ''
      );
      apiKeySetting.descEl.appendText('Saved in this vault\u2019s plugin data; do not sync it to a public repository.');
      if (preset?.keyUrl) {
        apiKeySetting.descEl.appendText(' ');
        apiKeySetting.descEl.createEl('a', { text: `Get a ${preset.label} key`, href: preset.keyUrl });
      }

      baseUrlSetting.settingEl.toggle(preset?.editableUrl ?? false);
      apiFormatSetting.settingEl.toggle(preset?.editableUrl ?? false);
    };

    // ── 2. Persona ──────────────────────────────────────────────────────────
    new Setting(containerEl).setName('Persona').setHeading();

    const getActivePersona = () =>
      this.plugin.settings.personas.find(
        p => p.id === this.plugin.settings.activePersonaId
      ) ?? this.plugin.settings.personas[0];

    // Active persona dropdown
    const personaDropSetting = new Setting(containerEl)
      .setName('Active persona')
      .setDesc('Choose the personality and system prompt for Engram');

    // System prompt textarea — re-rendered when persona changes
    const promptSetting = new Setting(containerEl)
      .setName('System prompt')
      .setDesc('Edit the system prompt for the currently selected persona. Changes save automatically.');

    let promptTextArea: HTMLTextAreaElement | null = null;

    const refreshPromptArea = () => {
      const persona = getActivePersona();
      if (promptTextArea) promptTextArea.value = persona.systemPrompt;
    };

    const buildPersonaDropdown = (drop: DropdownComponent) => {
      drop.selectEl.empty();
      for (const p of this.plugin.settings.personas) {
        drop.addOption(p.id, p.name);
      }
      drop
        .setValue(this.plugin.settings.activePersonaId)
        .onChange(async (value: string) => {
          this.plugin.settings.activePersonaId = value;
          await this.save();
          refreshPromptArea();
        });
    };

    let personaDrop: DropdownComponent | null = null;
    personaDropSetting.addDropdown(drop => {
      personaDrop = drop;
      buildPersonaDropdown(drop);
    });

    promptSetting.settingEl.addClass('engram-persona-setting');
    promptSetting.addTextArea(ta => {
      promptTextArea = ta.inputEl;
      ta.inputEl.rows = 8;
      ta.inputEl.addClass('engram-persona-prompt');
      ta
        .setValue(getActivePersona().systemPrompt)
        .onChange(async value => {
          const persona = getActivePersona();
          persona.systemPrompt = value;
          this.saveDebounced();
        });
    });

    // Persona action buttons: Save as new preset / Delete
    const personaBtnSetting = new Setting(containerEl);

    personaBtnSetting.addButton(btn =>
      btn.setButtonText('Save as new preset').onClick(async () => {
        const name = await showPromptDialog(this.app, {
          title: 'Save Persona Preset',
          message: 'Enter a name for the new persona preset:',
          placeholder: 'e.g. Code Reviewer'
        });
        if (!name || !name.trim()) return;

        const id = name.trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const systemPrompt = promptTextArea?.value ?? getActivePersona().systemPrompt;
        this.plugin.settings.personas.push({ id, name: name.trim(), systemPrompt });
        this.plugin.settings.activePersonaId = id;
        await this.save();
        // Rebuild dropdown with new option selected
        if (personaDrop) buildPersonaDropdown(personaDrop);
        new Notice(`Persona "${name.trim()}" saved.`);
      })
    );

    personaBtnSetting.addButton(btn =>
      btn.setButtonText('Delete this preset').setWarning().onClick(async () => {
        const persona = getActivePersona();
        if (persona.id === 'default') {
          new Notice('Cannot delete the Default persona.');
          return;
        }

        const confirmed = await showConfirmDialog(this.app, {
          title: 'Delete Persona',
          message: `Are you sure you want to delete the persona "${persona.name}"?`,
          confirmLabel: 'Delete',
          cancelLabel: 'Cancel',
          danger: true
        });
        if (!confirmed) return;

        this.plugin.settings.personas = this.plugin.settings.personas.filter(
          p => p.id !== persona.id
        );
        this.plugin.settings.activePersonaId = 'default';
        await this.save();
        if (personaDrop) buildPersonaDropdown(personaDrop);
        refreshPromptArea();
      })
    );

    // ── 3. Memory ───────────────────────────────────────────────────────────
    new Setting(containerEl).setName('Memory').setHeading();

    new Setting(containerEl)
      .setName('Enable memory system')
      .setDesc('Engram keeps a memory of important facts about you. It is stored next to your chat history in the plugin folder, not in your vault.')
      .addToggle(toggle =>
        toggle
          .setValue(this.plugin.settings.memoryEnabled)
          .onChange(async value => {
            this.plugin.settings.memoryEnabled = value;
            await this.save();
          })
      );

    new Setting(containerEl)
      .setName('Your memory')
      .setDesc('View, edit or delete the facts Engram remembers.')
      .addButton(btn =>
        btn.setButtonText('Open memory').onClick(() => {
          void this.plugin.openMemoryFile();
        })
      );

    new Setting(containerEl)
      .setName('Back up memory and chats')
      .setDesc('Choose a folder in your vault. Engram creates a dated backup folder there with your memory and every chat as notes. Do this before uninstalling the plugin: uninstalling deletes its data. Settings and API keys are not included.')
      .addButton(btn =>
        btn.setButtonText('Back up now').onClick(() => {
          this.plugin.startBackup();
        })
      );

    new Setting(containerEl)
      .setName('Import from a backup')
      .setDesc('Pick an Engram backup folder in your vault. Chats you already have are skipped and known memory facts are not repeated, so nothing is overwritten.')
      .addButton(btn =>
        btn.setButtonText('Import').onClick(() => {
          this.plugin.startRestore();
        })
      );

    new Setting(containerEl)
      .setName('Max memory tokens')
      .setDesc('Maximum memory sent to the model per message. The memory file itself is never trimmed.')
      .addText(text =>
        text
          .setPlaceholder('4000')
          .setValue(String(this.plugin.settings.maxMemoryTokens))
          .onChange(async value => {
            const parsed = Number.parseInt(value.trim(), 10);
            if (!Number.isNaN(parsed)) {
              this.plugin.settings.maxMemoryTokens = Math.max(100, parsed);
              this.saveDebounced();
            }
          })
      );

    new Setting(containerEl)
      .setName('Clear all memory')
      .setDesc('Remove every memory entry. Your own text in the memory stays. This cannot be undone.')
      .addButton(btn =>
        btn
          .setButtonText('Clear all memory')
          .setWarning()
          .onClick(() => { void this.plugin.clearAllMemory(); })
      );

    // ── 4. Vault Access ─────────────────────────────────────────────────────
    new Setting(containerEl).setName('Vault Access').setHeading();

    // Scope mode dropdown
    const scopeSetting = new Setting(containerEl)
      .setName('Knowledge scope')
      .setDesc('Which folders Engram is allowed to read');

    // Container for the structured folder selection UI
    const folderSelectorContainer = containerEl.createDiv({ cls: 'engram-folder-list-container' });

    const applyScopeVisibility = () => {
      const isAll = this.plugin.settings.scopeMode === 'all';
      folderSelectorContainer.style.display = isAll ? 'none' : 'flex';
    };

    scopeSetting.addDropdown(drop =>
      drop
        .addOption('all',       'All folders')
        .addOption('allowlist', 'Allow these folders only')
        .addOption('denylist',  'Block these folders')
        .setValue(this.plugin.settings.scopeMode)
        .onChange(async value => {
          this.plugin.settings.scopeMode = value as EngramSettings['scopeMode'];
          applyScopeVisibility();
          await this.save();
          renderFolderSelector();
        })
    );

    const renderFolderSelector = () => {
      folderSelectorContainer.empty();

      // Description label
      folderSelectorContainer.createDiv({
        text: this.plugin.settings.scopeMode === 'allowlist'
          ? 'Select folders to ALLOW access to (and their subfolders):'
          : 'Select folders to BLOCK access to (and their subfolders):',
        cls: 'setting-item-description'
      });

      // Search bar
      const searchContainer = folderSelectorContainer.createDiv({ cls: 'engram-folder-search-container' });
      const searchInput = searchContainer.createEl('input', {
        type: 'text',
        placeholder: 'Search folders...',
        cls: 'engram-folder-search'
      });

      const stopProp = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') {
          e.stopPropagation();
        }
      };
      searchInput.addEventListener('keydown', stopProp);
      searchInput.addEventListener('keypress', stopProp);
      searchInput.addEventListener('keyup', stopProp);

      // Scroll box
      const scrollBox = folderSelectorContainer.createDiv({ cls: 'engram-folder-scrollbox' });

      // Gather folders
      const folders = this.app.vault.getAllLoadedFiles()
        .filter((f): f is TFolder => f instanceof TFolder)
        .filter(f => f.path !== '/' && f.path !== '');

      folders.sort((a, b) => a.path.localeCompare(b.path));

      const renderList = (filterText: string = '') => {
        scrollBox.empty();

        const query = filterText.toLowerCase().trim();
        const filteredFolders = folders.filter(f => f.path.toLowerCase().includes(query));

        if (filteredFolders.length === 0) {
          scrollBox.createDiv({ text: 'No folders found', cls: 'engram-no-folders-msg' });
          return;
        }

        for (const folder of filteredFolders) {
          const path = folder.path;
          const segments = path.split('/');
          const name = segments[segments.length - 1];
          const depth = segments.length - 1;

          // Check explicit and inherited status
          const isExplicit = this.plugin.settings.scopeFolders.includes(path);
          const isInherited = this.plugin.settings.scopeFolders.some((sf: string) =>
            path.startsWith(sf + '/')
          );

          const itemEl = scrollBox.createDiv({
            cls: 'engram-folder-item' + (isInherited ? ' is-inherited' : '')
          });

          // Indentation spacer
          for (let d = 0; d < depth; d++) {
            itemEl.createDiv({ cls: 'engram-folder-indent' });
          }

          // Checkbox
          const checkbox = itemEl.createEl('input', {
            type: 'checkbox',
            cls: 'engram-folder-checkbox'
          });
          checkbox.checked = isExplicit || isInherited;

          if (isInherited) {
            checkbox.disabled = true;
          }

          // Label
          const nameEl = itemEl.createSpan({ text: name, cls: 'engram-folder-name' });
          nameEl.title = path;

          // Inherited badge
          if (isInherited) {
            itemEl.createSpan({ text: 'Inherited', cls: 'engram-folder-badge' });
          }

          // Toggle event
          if (!isInherited) {
            const toggleFolder = async () => {
              const checked = checkbox.checked;
              if (checked) {
                // User checked it -> add to list
                if (!this.plugin.settings.scopeFolders.includes(path)) {
                  this.plugin.settings.scopeFolders.push(path);
                }
              } else {
                // User unchecked it -> remove from list
                this.plugin.settings.scopeFolders = this.plugin.settings.scopeFolders.filter((sf: string) => sf !== path);
              }
              await this.save();
              renderFolderSelector(); // Re-render to cascade states
            };

            checkbox.addEventListener('change', (e) => {
              e.stopPropagation();
              void toggleFolder();
            });

            itemEl.setCssStyles({ cursor: 'pointer' });
            itemEl.addEventListener('click', (e) => {
              if (e.target !== checkbox) {
                checkbox.checked = !checkbox.checked;
                void toggleFolder();
              }
            });
          }
        }
      };

      searchInput.addEventListener('input', () => {
        renderList(searchInput.value);
      });

      renderList();
    };

    renderFolderSelector();
    applyScopeVisibility();

    // Edit permission level
    new Setting(containerEl)
      .setName('Edit permission level')
      .setDesc('Controls what Engram is allowed to do in your vault')
      .addDropdown(drop =>
        drop
          .addOption('read_only',   'Read only — search & read notes')
          .addOption('read_append', 'Read + Append — only add text to the end of notes')
          .addOption('full_edit',   'Full edit — create, edit, move, rename, delete')
          .setValue(this.plugin.settings.editPermission)
          .onChange(async value => {
            this.plugin.settings.editPermission = value as EngramSettings['editPermission'];
            await this.save();
          })
      );

    // ── 6. Semantic Search ──────────────────────────────────────────────────
    new Setting(containerEl).setName('Semantic Search (optional)').setHeading();

    containerEl.createEl('p', {
      text:
        'Compare notes conceptually using vector embeddings. This allows the AI to find relevant journals ' +
        'and notes by meaning rather than exact keywords. Select a provider and build the index manually below.',
      cls: 'engram-section-desc',
    });

    new Setting(containerEl)
      .setName('Embedding provider')
      .setDesc('Select the API/service to generate note embeddings')
      .addDropdown(drop =>
        drop
          .addOption('none', 'Disabled')
          .addOption('ollama', 'Local — Ollama')
          .addOption('openai', 'OpenAI')
          .addOption('custom', 'Custom OpenAI-compatible')
          .setValue(this.plugin.settings.embedProvider || 'none')
          .onChange(async value => {
            this.plugin.settings.embedProvider = value as EngramSettings['embedProvider'];
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            applyVisibility();
            await this.save();
          })
      );

    const ollamaUrlSetting = new Setting(containerEl)
      .setName('Ollama embeddings URL')
      .setDesc('Base URL of your Ollama instance')
      .addText(text =>
        text
          .setPlaceholder('http://localhost:11434')
          .setValue(this.plugin.settings.ollamaEmbedUrl || 'http://localhost:11434')
          .onChange(async value => {
            this.plugin.settings.ollamaEmbedUrl = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          })
      );

    const ollamaModelSetting = new Setting(containerEl)
      .setName('Ollama embedding model')
      .setDesc('Ollama model name (e.g. nomic-embed-text)')
      .addText(text =>
        text
          .setPlaceholder('nomic-embed-text')
          .setValue(this.plugin.settings.ollamaEmbedModel || 'nomic-embed-text')
          .onChange(async value => {
            this.plugin.settings.ollamaEmbedModel = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          })
      );

    const openaiApiKeySetting = new Setting(containerEl)
      .setName('OpenAI embeddings API Key')
      .setDesc('Optional. If left blank, the OpenAI provider key is used, but only when OpenAI is your active provider')
      .addText(text => {
        text
          .setPlaceholder('sk-...')
          .setValue(this.plugin.settings.openaiEmbedApiKey || '')
          .onChange(async value => {
            this.plugin.settings.openaiEmbedApiKey = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          });
        text.inputEl.type = 'password';
      });

    const openaiModelSetting = new Setting(containerEl)
      .setName('OpenAI embedding model')
      .setDesc('OpenAI model name (e.g. text-embedding-3-small)')
      .addText(text =>
        text
          .setPlaceholder('text-embedding-3-small')
          .setValue(this.plugin.settings.openaiEmbedModel || 'text-embedding-3-small')
          .onChange(async value => {
            this.plugin.settings.openaiEmbedModel = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          })
      );

    const customEmbedUrlSetting = new Setting(containerEl)
      .setName('Custom embeddings URL')
      .setDesc('Full endpoint URL for generating custom embeddings')
      .addText(text =>
        text
          .setPlaceholder('http://localhost:8080/v1/embeddings')
          .setValue(this.plugin.settings.customEmbedUrl || '')
          .onChange(async value => {
            this.plugin.settings.customEmbedUrl = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          })
      );

    const customEmbedModelSetting = new Setting(containerEl)
      .setName('Custom embedding model')
      .setDesc('Model identifier for custom embeddings')
      .addText(text =>
        text
          .setPlaceholder('my-embedding-model')
          .setValue(this.plugin.settings.customEmbedModel || '')
          .onChange(async value => {
            this.plugin.settings.customEmbedModel = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          })
      );

    const customEmbedApiKeySetting = new Setting(containerEl)
      .setName('Custom embeddings API Key')
      .setDesc('API key if required by the custom embeddings endpoint')
      .addText(text => {
        text
          .setPlaceholder('Optional API key')
          .setValue(this.plugin.settings.customEmbedApiKey || '')
          .onChange(async value => {
            this.plugin.settings.customEmbedApiKey = value.trim();
            if (this.plugin.embeddingIndex?.updateSettings) {
              this.plugin.embeddingIndex.updateSettings(this.plugin.settings);
            }
            this.saveDebounced();
          });
        text.inputEl.type = 'password';
      });

    const indexEmbeddingsSetting = new Setting(containerEl)
      .setName('Build semantic index')
      .setDesc('Scan and generate embeddings for all notes. This is required for semantic search to work.');

    let indexStatusEl: HTMLElement | null = null;
    indexEmbeddingsSetting.addButton(btn => {
      btn
        .setButtonText('Index Vault')
        .setCta()
        .onClick(async () => {
          btn.setButtonText('Indexing…').setDisabled(true);
          if (indexStatusEl) indexStatusEl.remove();
          try {
            new Notice('Engram: Indexing vault embeddings…');
            await this.plugin.embeddingIndex.build(
              (path: string) => this.plugin.indexer.readNote(path)
            );
            await this.plugin.persistIndex();
            new Notice(`Engram: Indexing complete! ${this.plugin.embeddingIndex.entryCount} notes indexed.`);
            indexStatusEl = indexEmbeddingsSetting.settingEl.createSpan({
              text: `${this.plugin.embeddingIndex.entryCount} notes indexed`,
              cls: 'engram-test-result engram-test-ok'
            });
            indexStatusEl.setCssStyles({ marginLeft: '12px' });
          } catch (err) {
            new Notice(`Indexing failed: ${err instanceof Error ? err.message : String(err)}`);
            indexStatusEl = indexEmbeddingsSetting.settingEl.createSpan({
              text: `Indexing failed`,
              cls: 'engram-test-result engram-test-err'
            });
            indexStatusEl.setCssStyles({ marginLeft: '12px' });
          } finally {
            btn.setButtonText('Index Vault').setDisabled(false);
          }
        });
    });

    // ── Unified Visibility Handler ───────────────────────────────────────────
    const applyVisibility = () => {
      renderProviderRows();

      const embed = this.plugin.settings.embedProvider ?? 'none';
      const isOllamaEmbed = embed === 'ollama';
      const isOpenAIEmbed = embed === 'openai';
      const isCustomEmbed = embed === 'custom';

      ollamaUrlSetting.settingEl.style.display = isOllamaEmbed ? '' : 'none';
      ollamaModelSetting.settingEl.style.display = isOllamaEmbed ? '' : 'none';

      openaiApiKeySetting.settingEl.style.display = isOpenAIEmbed ? '' : 'none';
      openaiModelSetting.settingEl.style.display = isOpenAIEmbed ? '' : 'none';

      customEmbedUrlSetting.settingEl.style.display = isCustomEmbed ? '' : 'none';
      customEmbedModelSetting.settingEl.style.display = isCustomEmbed ? '' : 'none';
      customEmbedApiKeySetting.settingEl.style.display = isCustomEmbed ? '' : 'none';

      indexEmbeddingsSetting.settingEl.style.display = embed !== 'none' ? '' : 'none';
    };

    applyVisibility();
    void loadModels();
  }
}
