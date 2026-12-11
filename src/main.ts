import { Plugin, WorkspaceLeaf, TFile, TFolder, Notice } from 'obsidian';
import { ENGRAM_VIEW_TYPE, ChatView } from './ChatView';
import { VaultIndexer } from './indexer';
import { EmbeddingIndex } from './embeddings';
import { ToolExecutor } from './tools';
import { ContextBuilder } from './context';
import { MemoryManager } from './memory/MemoryManager';
import { MemoryExtractor } from './memory/MemoryExtractor';
import { ProviderFactory } from './providers/ProviderFactory';
import { EngramSettingTab, DEFAULT_SETTINGS } from './settings';
import { ChatHistoryStore } from './chat/ChatHistoryStore';
import { ChatSessionService } from './chat/ChatSessionService';
import { PluginDataStore } from './storage/PluginDataStore';
import { scopeSignature, providerSignature } from './utils/settingsSignature';
import { setConfigDir, normalisePath } from './utils/pathUtils';
import { migrateSettings } from './utils/settingsMigration';
import { showMemoryEditor } from './ui/MemoryEditorModal';
import { showConfirmDialog } from './ui/ConfirmDialog';
import { FolderPickerModal } from './ui/FolderPickerModal';
import { backupToVault } from './backup/BackupService';
import { readBackup, isBackupFolderName } from './backup/RestoreService';
import { parseEntries, normalizeFact } from './memory/memoryFormat';
import type { ChatSession, EngramSettings } from './types';
import type { EmbeddingIndexData } from './embeddings';

export default class EngramPlugin extends Plugin {
  settings!: EngramSettings;
  dataStore: PluginDataStore = new PluginDataStore(this);
  indexer!: VaultIndexer;
  embeddingIndex!: EmbeddingIndex;
  providerFactory!: ProviderFactory;
  toolExecutor!: ToolExecutor;
  contextBuilder!: ContextBuilder;
  memoryManager!: MemoryManager;
  memoryExtractor!: MemoryExtractor;
  chatHistoryStore!: ChatHistoryStore;
  chatService!: ChatSessionService;
  /** Resolves once chat sessions are loaded (after the workspace layout is ready). */
  chatsReady: Promise<void> = new Promise<void>(resolve => { this.resolveChatsReady = resolve; });

  /** Current sessions, newest first. Owned by ChatSessionService. */
  get chatSessions(): ChatSession[] {
    return this.chatService ? this.chatService.sessions : [];
  }

  private resolveChatsReady!: () => void;

  private indexRebuildTimer: number | null = null;
  private scopeRebuildTimer: number | null = null;
  private pendingMigrationMessages: string[] = [];
  /** Vault path of the memory file from before it moved into the plugin folder ('' if none). */
  private legacyMemoryPath = '';
  private lastScopeSig = '';
  private lastProviderSig = '';
  // ── Lifecycle ───────────────────────────────────────────────────────────────

  async onload(): Promise<void> {
    await this.loadSettings();
    setConfigDir(this.app.vault.configDir);

    // Chat store lives inside the plugin's own data folder, never in a visible
    // vault folder. Nothing touches it until the layout is ready.
    const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.chatHistoryStore = new ChatHistoryStore(this.app, `${pluginDir}/chats`);
    this.chatService = new ChatSessionService(this.chatHistoryStore, {
      onChanged: () => this.notifyChatViewsSessionsChanged(),
    });

    this.initServices();

    // Memory writes, chat loading, vault events and indexing wait until Obsidian
    // has finished loading the vault (sync may still be delivering files before that).
    this.app.workspace.onLayoutReady(() => { void this.onLayoutReadyInit(); });

    // Make sure unsaved chat messages reach disk when Obsidian quits. Only add a
    // task when there is something to write: any task at all makes Obsidian
    // cancel the close, show "Saving...", and close the window again afterwards.
    this.registerEvent(
      this.app.workspace.on('quit', (tasks) => {
        if (!this.chatService.hasPending()) return;
        if (tasks?.add) tasks.add(() => this.flushAllChats());
        else void this.flushAllChats();
      })
    );

    // Register sidebar view
    this.registerView(ENGRAM_VIEW_TYPE, leaf => new ChatView(leaf, this));

    // Ribbon icon
    this.addRibbonIcon('brain', 'Open Engram', () => this.activateView());

    // Command palette
    this.addCommand({
      id: 'open-engram',
      name: 'Open Engram sidebar',
      callback: () => this.activateView(),
    });

    this.addCommand({
      id: 'engram-reindex-vault',
      name: 'Re-index vault',
      callback: () => this.rebuildIndex(),
    });

    this.addCommand({
      id: 'engram-backup',
      name: 'Back up memory and chats to the vault',
      callback: () => this.startBackup(),
    });

    this.addCommand({
      id: 'engram-restore',
      name: 'Import memory and chats from a backup',
      callback: () => this.startRestore(),
    });

    this.addCommand({
      id: 'engram-open-memory',
      name: 'Open memory',
      callback: () => this.openMemoryFile(),
    });

    // Settings tab
    this.addSettingTab(new EngramSettingTab(this.app, this));

  }

  /** Runs once, after the workspace layout (and with it the vault) is ready. */
  private async onLayoutReadyInit(): Promise<void> {
    this.memoryManager.markReady();
    await this.migrateLegacyMemory();
    for (const message of this.pendingMigrationMessages) new Notice(message, 15000);
    this.pendingMigrationMessages = [];

    try {
      await this.chatHistoryStore.initialize();
      await this.loadChatSessions();
    } catch (e) {
      console.error('[Engram] Failed to load chat sessions:', e);
    } finally {
      this.resolveChatsReady();
    }

    // Watch vault for changes (index + chat sync)
    this.registerVaultEvents();

    // Build vault index (non-blocking)
    void this.buildIndexInBackground();
  }

  onunload(): void {
    if (this.indexRebuildTimer) window.clearTimeout(this.indexRebuildTimer);
    if (this.scopeRebuildTimer) window.clearTimeout(this.scopeRebuildTimer);
    // Write any unsaved chat messages instead of discarding them
    void this.flushAllChats();
  }

  // ── Settings ────────────────────────────────────────────────────────────────

  async loadSettings(): Promise<void> {
    await this.dataStore.load();
    const data = this.dataStore.get();
    // Before the old setting is dropped: where the memory file used to live in the vault
    const storedMemoryPath = (data?.settings as { memoryPath?: unknown } | undefined)?.memoryPath;
    this.legacyMemoryPath = typeof storedMemoryPath === 'string' ? storedMemoryPath.trim() : '';
    const migration = migrateSettings(data?.settings, DEFAULT_SETTINGS);
    this.settings = migration.settings;
    this.pendingMigrationMessages = migration.messages;

    // Persist the migration result so one-time steps never run twice
    if (migration.changed || !data?.settings) {
      await this.dataStore.update(d => { d.settings = this.settings; });
    }

    this.lastScopeSig = scopeSignature(this.settings);
    this.lastProviderSig = providerSignature(this.settings);
  }
  async saveSettings(): Promise<void> {
    await this.dataStore.update(d => { d.settings = this.settings; });

    // Propagate to all services
    this.providerFactory?.updateSettings(this.settings);
    this.toolExecutor?.updateSettings(this.settings);
    this.contextBuilder?.updateSettings(this.settings);
    this.indexer?.updateSettings(this.settings);

    // Rebuild the index only when scope/exclusion rules changed (debounced)
    const scopeSig = scopeSignature(this.settings);
    if (scopeSig !== this.lastScopeSig) {
      this.lastScopeSig = scopeSig;
      this.scheduleIndexRebuild();
    }

    // Only re-check the connection when provider-related settings changed
    const providerSig = providerSignature(this.settings);
    const providerChanged = providerSig !== this.lastProviderSig;
    this.lastProviderSig = providerSig;

    // Propagate to active views
    const leaves = this.app.workspace.getLeavesOfType(ENGRAM_VIEW_TYPE);
    for (const leaf of leaves) {
      if (leaf.view instanceof ChatView) {
        void leaf.view.onSettingsUpdate(providerChanged);
      }
    }
  }

  /** Debounced (2 s) background index build used after scope settings change. */
  private scheduleIndexRebuild(): void {
    if (this.scopeRebuildTimer) window.clearTimeout(this.scopeRebuildTimer);
    this.scopeRebuildTimer = window.setTimeout(() => {
      this.scopeRebuildTimer = null;
      void this.buildIndexInBackground();
    }, 2000);
  }

  // ── Model list (called from settings UI) ─────────────────────────────────────

  /**
   * Fetch the chat models offered by the provider as currently configured,
   * including edits not yet saved. Doubles as the connection test.
   */
  async listModels(): Promise<string[]> {
    this.providerFactory.updateSettings(this.settings);
    return this.providerFactory.listModels();
  }

  // ── Memory helpers ───────────────────────────────────────────────────────────

  /**
   * One-time move: copy the memory file from its old place in the vault into the
   * plugin folder, and add any facts that were queued while it was missing. The
   * old vault file is left untouched.
   */
  private async migrateLegacyMemory(): Promise<void> {
    const legacy = this.legacyMemoryPath;
    this.legacyMemoryPath = '';
    try {
      const adapter = this.app.vault.adapter;
      if (legacy && !(await adapter.exists(this.memoryManager.path))) {
        const file = this.app.vault.getAbstractFileByPath(normalisePath(legacy));
        if (file instanceof TFile) {
          const res = await this.memoryManager.saveRaw(await this.app.vault.read(file));
          if (res.ok) {
            new Notice(
              `Engram: your memory was copied from "${legacy}" into the plugin folder. ` +
              'The old file in your vault is untouched; you can delete it.',
              15000
            );
          }
        }
      }

      const data = this.dataStore.get();
      const queued = Array.isArray(data.pendingMemoryFacts) ? (data.pendingMemoryFacts as string[]) : [];
      if (queued.length > 0) await this.memoryManager.add(queued);
      if ('pendingMemoryFacts' in data || 'memoryState' in data) {
        await this.dataStore.update(d => { delete d.pendingMemoryFacts; delete d.memoryState; });
      }
    } catch (e) {
      console.warn('[Engram] Could not move the memory file:', e);
    }
  }

  /** Show the memory in an editor. The file is in the plugin folder, so it cannot open as a note. */
  async openMemoryFile(): Promise<void> {
    await showMemoryEditor(this.app, this.memoryManager);
  }

  /** Remove every memory entry (free text in the file stays). Asks first. */
  async clearAllMemory(): Promise<void> {
    const ok = await showConfirmDialog(this.app, {
      title: 'Clear all memory?',
      message: 'This removes every memory entry. Your own text in the memory stays. This cannot be undone.',
      confirmLabel: 'Clear all',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!ok) return;
    const result = await this.memoryManager.clearAll();
    if (result.ok) new Notice('Engram: memory cleared.');
    else new Notice(`Engram: could not clear memory: ${result.message ?? result.reason}`);
  }

  // ── Backup ───────────────────────────────────────────────────────────────────

  /**
   * Ask for a folder in the vault, create "Engram backup <date>" there, and copy
   * the memory and every chat into it as notes. Uninstalling the plugin deletes
   * its own folder, so this is how the user keeps their data.
   */
  startBackup(): void {
    new FolderPickerModal(this.app, parent => { void this.runBackup(parent); }).open();
  }

  private async runBackup(parent: string): Promise<void> {
    try {
      await this.flushAllChats();
      const memory = await this.memoryManager.load();
      const result = await backupToVault(this.app, parent, memory, this.chatService.sessions);
      new Notice(
        `Engram: backed up ${result.chats} chat${result.chats === 1 ? '' : 's'}` +
        `${result.memory ? ' and your memory' : ''} to "${result.folder}".`,
        10000
      );
    } catch (e) {
      console.error('[Engram] Backup failed:', e);
      new Notice(`Engram: backup failed: ${(e as Error).message}`, 10000);
    }
  }

  /** Ask which "Engram backup …" folder to import, then add what is missing. */
  startRestore(): void {
    const picker = new FolderPickerModal(this.app, folder => { void this.runRestore(folder); }, {
      placeholder: 'Choose the backup folder to import…',
      includeRoot: false,
      nameFilter: isBackupFolderName,
    });
    if (picker.getItems().length === 0) {
      new Notice('Engram: no "Engram backup" folder found in this vault. Make a backup first, or sync one in.', 10000);
      return;
    }
    picker.open();
  }

  /**
   * Import is additive: chats that already exist (same id) are skipped, and
   * memory facts already known are not repeated. Nothing is overwritten.
   */
  private async runRestore(folder: string): Promise<void> {
    try {
      const backup = await readBackup(this.app, folder);

      const chatsAdded = this.chatService.addImported(backup.sessions);
      await this.flushAllChats();

      let factsAdded = 0;
      if (backup.memory.trim()) {
        const current = await this.memoryManager.parse();
        if (current.raw.trim() === '') {
          // The memory file is blank: restore it as it was, dates included
          const res = await this.memoryManager.saveRaw(backup.memory);
          if (res.ok) factsAdded = parseEntries(backup.memory).length;
        } else {
          const known = new Set(current.entries.map(e => normalizeFact(e.fact).toLowerCase()));
          const fresh = parseEntries(backup.memory)
            .map(e => e.fact)
            .filter(f => !known.has(normalizeFact(f).toLowerCase()));
          if (fresh.length > 0) {
            const res = await this.memoryManager.add(fresh);
            if (res.status === 'saved') factsAdded = fresh.length;
          }
        }
      }

      const skipped = backup.sessions.length - chatsAdded;
      const parts = [
        `${chatsAdded} chat${chatsAdded === 1 ? '' : 's'} added`,
        `${factsAdded} memory fact${factsAdded === 1 ? '' : 's'} added`,
      ];
      if (skipped > 0) parts.push(`${skipped} chat${skipped === 1 ? '' : 's'} already here`);
      if (backup.skipped.length > 0) parts.push(`${backup.skipped.length} note${backup.skipped.length === 1 ? '' : 's'} not recognised`);
      new Notice(`Engram: import done. ${parts.join(', ')}.`, 12000);
    } catch (e) {
      console.error('[Engram] Import failed:', e);
      new Notice(`Engram: import failed: ${(e as Error).message}`, 10000);
    }
  }
  // ── Chat Sessions ────────────────────────────────────────────────────────────

  /**
   * Load chat sessions at startup, migrating any chats from the old,
   * vault-visible storage folders used by previous versions (pre-5.1) into
   * the plugin's own storage folder. Each legacy folder is checked once;
   * migrated files are removed from the vault afterwards.
   */
  async loadChatSessions(): Promise<void> {
    await this.migrateLegacyVaultChats();
    await this.chatService.loadAll();
  }

  /** One-time cleanup: move any chats left behind in a visible vault folder into the plugin's own storage. */
  private async migrateLegacyVaultChats(): Promise<void> {
    const LEGACY_PATHS = ['Intelligence/Chats', '.engram/chats'];
    let migrated = 0;

    for (const legacyPath of LEGACY_PATHS) {
      const folder = this.app.vault.getAbstractFileByPath(normalisePath(legacyPath));
      if (!(folder instanceof TFolder)) continue;

      for (const child of [...folder.children]) {
        if (!(child instanceof TFile) || child.extension !== 'json') continue;
        try {
          const raw = await this.app.vault.read(child);
          const parsed = JSON.parse(raw) as { id?: unknown; messages?: unknown };
          if (parsed && typeof parsed.id === 'string' && Array.isArray(parsed.messages) && !(await this.chatHistoryStore.exists(parsed.id))) {
            await this.chatHistoryStore.save(parsed as unknown as ChatSession);
            migrated++;
          }
        } catch (e) {
          console.warn(`[Engram] Skipping unreadable legacy chat file "${child.path}":`, e);
        }
        try { await this.app.fileManager.trashFile(child); } catch { /* best effort */ }
      }

      try {
        const refreshed = this.app.vault.getAbstractFileByPath(normalisePath(legacyPath));
        if (refreshed instanceof TFolder && refreshed.children.length === 0) {
          await this.app.fileManager.trashFile(refreshed);
        }
      } catch { /* best effort */ }
    }

    if (migrated > 0) {
      new Notice(`Engram: moved ${migrated} chat(s) out of the vault into the plugin's own storage.`);
    }
  }

  /**
   * Upsert a session in memory and schedule a debounced write to its storage file.
   * Empty sessions (no messages) are kept in memory for the UI but have no file.
   */
  upsertChatSession(session: ChatSession): void {
    this.chatService.upsert(session);
  }

  /** Delete a session from memory and permanently remove its storage file. */
  deleteChatSession(id: string): void {
    this.chatService.remove(id);
  }

  /** Write one chat's unsaved changes to disk now (e.g. when switching chats). */
  flushChat(id: string): Promise<void> {
    return this.chatService.flush(id);
  }

  /** Write all unsaved chat changes to disk now (view close, quit, unload). */
  flushAllChats(): Promise<void> {
    return this.chatService.flushAll();
  }

  // ── Services ─────────────────────────────────────────────────────────────────

  private initServices(): void {
    this.indexer = new VaultIndexer(this.app, this.settings);
    this.embeddingIndex = new EmbeddingIndex(this.app, this.settings);
    this.providerFactory = new ProviderFactory(this.settings);
    this.toolExecutor = new ToolExecutor(this.app, this.indexer, this.settings, this.embeddingIndex);
    const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    // Next to the chats folder, inside the plugin's own data folder
    this.memoryManager = new MemoryManager(this.app, `${pluginDir}/Memory.md`);
    // Wire MemoryManager into ToolExecutor so the save_memory / update_memory / delete_memory tools work.
    this.toolExecutor.setMemoryManager(this.memoryManager);
    this.contextBuilder = new ContextBuilder(
      this.app,
      this.settings,
      this.indexer,
      this.memoryManager
    );
    this.memoryExtractor = new MemoryExtractor(this.providerFactory, this.memoryManager);
  }

  // ── Vault Indexing ────────────────────────────────────────────────────────────

  private async buildIndexInBackground(): Promise<void> {
    const data = this.dataStore.get();
    const savedIndex = data?.index ?? null;
    const savedEmbeds = (data?.embeddings as EmbeddingIndexData | undefined) ?? null;

    try {
      await this.indexer.build(savedIndex);

      this.embeddingIndex.load(savedEmbeds);

      await this.persistIndex();
    } catch (e) {
      console.error('[Engram] Indexing error:', e);
    }
  }

  async persistIndex(): Promise<void> {
    const index = this.indexer.getSerializable();
    const embeddings = this.embeddingIndex.isReady ? this.embeddingIndex.toJSON() : undefined;
    await this.dataStore.update(d => {
      d.index = index;
      if (embeddings) d.embeddings = embeddings;
    });
  }

  private async rebuildIndex(): Promise<void> {
    new Notice('Engram: Re-indexing vault…');
    await this.indexer.build(null);
    await this.persistIndex();
    new Notice(`Engram: ${this.indexer.noteCount} notes indexed`);
  }

  // ── Vault Events ──────────────────────────────────────────────────────────────

  private registerVaultEvents(): void {
    this.registerEvent(
      this.app.vault.on('create', async file => {
        if (!(file instanceof TFile)) return;

        if (file.extension === 'md') {
          await this.indexer.updateFile(file);
          this.schedulePersist();
        }
      })
    );

    this.registerEvent(
      this.app.vault.on('modify', async file => {
        if (!(file instanceof TFile)) return;

        if (file.extension === 'md') {
          await this.indexer.updateFile(file);
          this.schedulePersist();
        }
      })
    );

    this.registerEvent(
      this.app.vault.on('delete', file => {
        if (!(file instanceof TFile)) return;

        if (file.extension === 'md') {
          this.indexer.removeFile(file.path);
          this.embeddingIndex.removeFile(file.path);
          this.schedulePersist();
        }
      })
    );

    this.registerEvent(
      this.app.vault.on('rename', async (file, oldPath) => {
        if (file instanceof TFile && file.extension === 'md') {
          await this.indexer.renameFile(file, oldPath);
          this.embeddingIndex.renameFile(oldPath, file.path, file.stat.mtime);
          this.schedulePersist();
        }
      })
    );
  }

  private schedulePersist(): void {
    if (this.indexRebuildTimer) window.clearTimeout(this.indexRebuildTimer);
    this.indexRebuildTimer = window.setTimeout(() => { void this.persistIndex(); }, 5000);
  }

  /**
   * Notify all open ChatView instances that the session list has changed.
   * Views will refresh their session sidebar without disturbing the active chat.
   */
  notifyChatViewsSessionsChanged(): void {
    const leaves = this.app.workspace.getLeavesOfType(ENGRAM_VIEW_TYPE);
    for (const leaf of leaves) {
      if (leaf.view instanceof ChatView) {
        leaf.view.onExternalSessionsChanged();
      }
    }
  }

  // ── View ──────────────────────────────────────────────────────────────────────

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = null;
    const leaves = workspace.getLeavesOfType(ENGRAM_VIEW_TYPE);

    if (leaves.length > 0) {
      leaf = leaves[0];
    } else {
      leaf = workspace.getRightLeaf(false);
      if (leaf) await leaf.setViewState({ type: ENGRAM_VIEW_TYPE, active: true });
    }

    if (leaf) await workspace.revealLeaf(leaf);
  }
}

