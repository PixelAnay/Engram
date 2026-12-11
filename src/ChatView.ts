/**
 * ChatView.ts — Engram sidebar view
 * Slim orchestrator wiring all sub-components.
 */

import { ItemView, WorkspaceLeaf, Notice, setIcon, TFile, Menu, Platform } from 'obsidian';
import type EngramPlugin from './main';
import type { ChatMessage, StreamChunk, MessageContentPart } from './types';
import { SessionManager } from './chat/SessionManager';
import { ChatHistoryModal } from './ui/ChatHistoryModal';
import { MentionAutocomplete } from './chat/MentionAutocomplete';
import { MessageRenderer, type DisplayMessage, type ToolEvent } from './ui/MessageRenderer';
import { SlashCommandHandler } from './commands/SlashCommandHandler';
import { showConfirmDialog } from './ui/ConfirmDialog';
import { showMemoryReviewDialog } from './ui/MemoryReviewModal';
import { findTurnUserIndex, lastAssistantIndexFrom } from './chat/turnHelpers';

export const ENGRAM_VIEW_TYPE = 'engram-view';
/** @deprecated Use ENGRAM_VIEW_TYPE */
export const LLAMA_CHAT_VIEW_TYPE = ENGRAM_VIEW_TYPE;

export class ChatView extends ItemView {
  private plugin: EngramPlugin;

  // ── State ─────────────────────────────────────────────────────────────────
  private messages: ChatMessage[] = [];
  private displayMessages: DisplayMessage[] = [];
  private isStreaming = false;
  /** True once the active chat session has been picked (after the layout is ready). */
  private sessionsLoaded = false;
  private closed = false;

  // ── Sub-components ────────────────────────────────────────────────────────
  private sessionManager!: SessionManager;
  private mentionAutocomplete!: MentionAutocomplete;
  private slashCommandHandler!: SlashCommandHandler;
  private messageRenderer!: MessageRenderer;

  // ── DOM refs ──────────────────────────────────────────────────────────────
  private statusDot!: HTMLElement;
  private statusLabel!: HTMLElement;
  /** Model name shown in the status line; kept so a notice can extend it. */
  private connectedInfo = '';
  private messagesContainer!: HTMLElement;
  private inputArea!: HTMLTextAreaElement;
  private sendBtn!: HTMLButtonElement;
  private stopBtn!: HTMLButtonElement;
  private chatSelectBtn!: HTMLButtonElement;
  private permBadge!: HTMLElement;
  private personaBadge!: HTMLElement;
  private contextStatusEl!: HTMLElement;
  private memoryToast!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, plugin: EngramPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string { return ENGRAM_VIEW_TYPE; }
  getDisplayText(): string { return 'Engram'; }
  getIcon(): string { return 'brain'; }

  async onOpen(): Promise<void> {
    this.isStreaming = false;
    this.buildUI();

    this.sessionManager = new SessionManager(this.plugin);
    this.messageRenderer = new MessageRenderer(
      this.app,
      this.messagesContainer,
      this,
      (content) => { void navigator.clipboard.writeText(content); },
      (idx) => this.editMessage(idx),
      (idx) => { void this.regenerateMessage(idx); },
      (path) => { void this.openNotes([path]); },
      this.plugin.indexer
    );

    this.plugin.toolExecutor.onOpenNotes = (paths: string[]) => { void this.openNotes(paths); };

    // Slash commands
    this.slashCommandHandler = new SlashCommandHandler(
      this.inputArea,
      this.inputArea.parentElement!,
      {
        onMemory: () => this.runMemoryExtraction(),
        onForget: () => this.plugin.openMemoryFile(),
        onPersona: () => this.showPersonaSwitcher(),
        onExport: () => this.exportConversation(),
        onClear: () => this.clearChat(),
        onScope: () => this.showScopeInfo(),
      }
    );

    // Mention autocomplete
    this.mentionAutocomplete = new MentionAutocomplete(
      this.inputArea,
      this.inputArea.parentElement!,
      this.plugin.indexer,
      () => { /* note selected */ }
    );

    this.watchMobileKeyboard();

    // Obsidian waits for onOpen while it restores the saved layout ("load layout"
    // at startup). Chats only load after the layout is ready, and the connection
    // check is a network round trip, so neither may be awaited here.
    void this.finishOpen();
  }

  /** Second half of onOpen: show the chat once sessions are loaded, then check the connection. */
  private async finishOpen(): Promise<void> {
    await this.plugin.chatsReady;
    if (this.closed) return;
    const session = this.sessionManager.initialize();
    this.messages = [...session.messages];
    this.displayMessages = MessageRenderer.buildDisplayMessages(this.messages);
    this.sessionsLoaded = true;

    this.renderMessages();
    this.refreshSessionControls();
    this.updateProviderBadge();
    this.updatePersonaBadge();
    await this.checkConnection();
  }

  /** Id of the chat shown in this view ('' before it has loaded). */
  getActiveSessionId(): string {
    return this.sessionManager?.currentId ?? '';
  }

  /**
   * Keep the typing box above the on-screen keyboard on phones and tablets.
   * Obsidian shrinks its main area for the keyboard, but not the side drawers
   * (fixed height), which is where this view usually lives on a phone. So
   * measure how far the keyboard reaches into this view and pad the view's
   * bottom by exactly that much. Where Obsidian already made room, the overlap
   * is 0 and nothing changes.
   */
  private watchMobileKeyboard(): void {
    if (!Platform.isMobile) return;
    const root = this.containerEl.children[1] as HTMLElement;

    const update = (eventHeight?: number) => {
      const cssHeight = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--keyboard-height')
      ) || 0;
      const keyboard = eventHeight ?? cssHeight;
      // Top edge of the keyboard: from Obsidian's keyboard height, or from the
      // visual viewport where the system resizes it instead
      const vv = window.visualViewport;
      const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const keyboardTop = keyboard > 0 ? Math.min(visibleBottom, window.innerHeight - keyboard) : visibleBottom;

      root.setCssProps({ '--engram-keyboard-offset': '0px' });
      const overlap = Math.max(0, root.getBoundingClientRect().bottom - keyboardTop);
      root.setCssProps({ '--engram-keyboard-offset': `${Math.round(overlap)}px` });
      root.toggleClass('engram-keyboard-open', overlap > 0);
      if (overlap > 0 && activeDocument.activeElement === this.inputArea) this.scrollToBottom();
    };

    const onShow = (e: Event) => {
      const h = (e as Event & { keyboardHeight?: number }).keyboardHeight;
      update(typeof h === 'number' ? h : undefined);
      // The CSS variable and viewport settle during the keyboard animation
      window.setTimeout(() => update(), 350);
    };
    const onHide = () => { update(0); window.setTimeout(() => update(), 350); };

    this.registerDomEvent(window, 'keyboardWillShow' as keyof WindowEventMap, onShow);
    this.registerDomEvent(window, 'keyboardDidShow' as keyof WindowEventMap, onShow);
    this.registerDomEvent(window, 'keyboardWillHide' as keyof WindowEventMap, onHide);
    this.registerDomEvent(window, 'keyboardDidHide' as keyof WindowEventMap, onHide);
    this.registerDomEvent(window, 'resize', () => update());
    if (window.visualViewport) {
      const vv = window.visualViewport;
      const onVv = () => update();
      vv.addEventListener('resize', onVv);
      this.register(() => vv.removeEventListener('resize', onVv));
    }
    // Focusing the box opens the keyboard; re-measure once it is up
    this.registerDomEvent(this.inputArea, 'focus', () => window.setTimeout(() => update(), 400));
    this.registerDomEvent(this.inputArea, 'blur', () => window.setTimeout(() => update(), 400));
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.plugin.providerFactory.abort();
    this.isStreaming = false;
    // Never lose the last messages: write pending chat changes now
    await this.plugin.flushAllChats();
    this.mentionAutocomplete?.destroy();
    this.slashCommandHandler?.hide();

    // Clean up overlays
    const doc = activeDocument;
    doc.querySelectorAll(
      '.engram-chat-overlay, .engram-persona-overlay, .engram-undo-panel-overlay, .engram-modal-overlay'
    ).forEach(el => el.remove());
  }

  // ── UI Construction ────────────────────────────────────────────────────────

  private buildUI(): void {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass('engram-chat-root');
    root.setCssStyles({ padding: '0' });

    // ── Header ────────────────────────────────────────────────────────────────
    // Row 1: title + permission on the left, three icon buttons on the right.
    // Row 2: connection dot, model, persona, and the open chat's title.
    const header = root.createDiv('engram-header');

    const titleRow = header.createDiv('engram-header-title-row');
    titleRow.createSpan('engram-header-title').textContent = 'Engram';

    // Edit permission (Read → Append → Full edit), next to the title
    this.permBadge = titleRow.createEl('button', {
      cls: 'engram-perm-badge',
      attr: { title: 'AI edit permission. Click to change.' },
    });
    this.updatePermBadge();
    this.permBadge.addEventListener('click', () => { void this.cyclePermission(); });

    const headerActions = titleRow.createDiv('engram-header-actions');
    const iconButton = (icon: string, label: string, onClick: (e: MouseEvent) => void): HTMLButtonElement => {
      const btn = headerActions.createEl('button', { cls: 'engram-icon-btn', attr: { 'aria-label': label, title: label } });
      setIcon(btn, icon);
      btn.addEventListener('click', onClick);
      return btn;
    };
    iconButton('history', 'Chat history', () => { if (!this.isStreaming) this.showChatSwitcher(); });
    iconButton('square-pen', 'New chat', () => this.startNewChat());
    iconButton('more-horizontal', 'More', (e) => this.showMoreMenu(e));

    const metaRow = header.createDiv('engram-header-meta');
    this.statusDot = metaRow.createSpan('engram-status-dot');
    this.statusLabel = metaRow.createSpan('engram-status-label');
    this.statusLabel.textContent = 'Connecting…';
    metaRow.createSpan({ cls: 'engram-meta-sep', text: '·' });
    this.personaBadge = metaRow.createEl('button', { cls: 'engram-persona-switcher', attr: { title: 'Switch persona' } });
    this.personaBadge.addEventListener('click', () => this.showPersonaSwitcher());

    this.chatSelectBtn = metaRow.createEl('button', { cls: 'engram-chat-title-btn', attr: { title: 'Chat history' } });
    this.chatSelectBtn.addEventListener('click', () => {
      if (this.isStreaming) return;
      this.showChatSwitcher();
    });

    // Context status + memory toast
    this.contextStatusEl = header.createDiv('engram-context-status');
    this.contextStatusEl.setCssStyles({ display: 'none' });

    this.memoryToast = header.createDiv('engram-memory-toast');
    this.memoryToast.setCssStyles({ display: 'none' });

    // ── Messages ──────────────────────────────────────────────────────────────
    this.messagesContainer = root.createDiv('engram-messages');

    // ── Input bar ─────────────────────────────────────────────────────────────
    const inputBar = root.createDiv('engram-input-bar');
    const inputWrapper = inputBar.createDiv('engram-input-wrapper');

    this.inputArea = inputWrapper.createEl('textarea', {
      cls: 'engram-input',
      attr: { placeholder: 'Ask anything… or type / for commands', rows: '1' },
    });

    this.inputArea.addEventListener('input', () => {
      this.inputArea.setCssStyles({ height: 'auto' });
      this.inputArea.setCssStyles({ height: Math.min(this.inputArea.scrollHeight, 160) + 'px' });
      const consumed = this.slashCommandHandler?.handleInput();
      if (!consumed) this.mentionAutocomplete?.handleInput();
    });

    this.inputArea.addEventListener('keydown', (e: KeyboardEvent) => {
      if (this.slashCommandHandler?.handleKeydown(e)) return;
      if (this.mentionAutocomplete?.handleKeydown(e)) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        // On phones Enter adds a new line; the Send button sends
        if (Platform.isPhone) return;
        e.preventDefault();
        if (!this.isStreaming) void this.sendMessage();
      }
    });

    this.inputArea.addEventListener('blur', () => {
      window.setTimeout(() => {
        this.mentionAutocomplete?.hide();
        this.slashCommandHandler?.hide();
      }, 200);
    });

    this.inputArea.addEventListener('keyup', (e) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Backspace'].includes(e.key)) {
        this.mentionAutocomplete?.handleCursorMove();
      }
    });

    this.inputArea.addEventListener('click', () => {
      this.mentionAutocomplete?.handleCursorMove();
    });

    // Send / Stop sit inside the typing box, at its right end
    this.sendBtn = inputWrapper.createEl('button', {
      cls: 'engram-send-btn',
      attr: { 'aria-label': 'Send', title: 'Send (Enter)' },
    });
    setIcon(this.sendBtn, 'send');
    this.sendBtn.addEventListener('click', () => { void this.sendMessage(); });

    this.stopBtn = inputWrapper.createEl('button', {
      cls: 'engram-stop-btn',
      attr: { 'aria-label': 'Stop', title: 'Stop' },
    });
    setIcon(this.stopBtn, 'square');
    this.stopBtn.setCssStyles({ display: 'none' });
    this.stopBtn.addEventListener('click', () => {
      // Only ask the running turn to stop. The input stays locked until executeTurn
      // has finished and saved, so a new message can never overlap the old turn.
      this.plugin.providerFactory.abort();
      this.stopBtn.disabled = true;
    });
  }

  /** Cycle the AI edit permission: Read → Append → Full edit → Read. */
  private async cyclePermission(): Promise<void> {
    const order = ['read_only', 'read_append', 'full_edit'] as const;
    const current = order.indexOf(this.plugin.settings.editPermission);
    const next = order[(current + 1) % order.length];
    this.plugin.settings.editPermission = next;
    await this.plugin.saveSettings();

    const names: Record<string, string> = {
      read_only: 'Read Only',
      read_append: 'Append',
      full_edit: 'Full Edit',
    };
    new Notice(`Permission set to: ${names[next]}`);
    this.updatePermBadge();
  }

  /** Overflow menu for actions that don't need a permanent button. */
  private showMoreMenu(e: MouseEvent): void {
    const menu = new Menu();
    menu.addItem(i => i.setTitle('Check connection').setIcon('refresh-cw').onClick(() => { void this.checkConnection(); }));
    menu.addItem(i => i.setTitle('Switch persona').setIcon('user-round').onClick(() => this.showPersonaSwitcher()));
    menu.addSeparator();
    menu.addItem(i => i.setTitle('Open memory').setIcon('book-open').onClick(() => { void this.plugin.openMemoryFile(); }));
    menu.addItem(i => i.setTitle('Undo AI edits').setIcon('rotate-ccw').onClick(() => this.showUndoPanel()));
    menu.addItem(i => i.setTitle('Export this chat').setIcon('file-output').onClick(() => { void this.exportConversation(); }));
    menu.addItem(i => i.setTitle('Back up memory and chats').setIcon('archive').onClick(() => this.plugin.startBackup()));
    menu.addItem(i => i.setTitle('Import from a backup').setIcon('archive-restore').onClick(() => this.plugin.startRestore()));
    menu.addSeparator();
    menu.addItem(i => i.setTitle('Settings').setIcon('settings').onClick(() => {
      // app.setting is not part of the public typings
      const setting = (this.app as unknown as {
        setting?: { open(): void; openTabById(id: string): void };
      }).setting;
      setting?.open();
      setting?.openTabById('engram-chat');
    }));
    menu.showAtMouseEvent(e);
  }

  // ── Connection ─────────────────────────────────────────────────────────────

  async checkConnection(): Promise<void> {
    this.setStatus('connecting');
    try {
      const model = await this.plugin.providerFactory.healthCheck();
      this.connectedInfo = model;
      this.setStatus('connected', model);
    } catch (e) {
      this.setStatus('error', (e as Error).message);
    }
  }

  private setStatus(state: 'connecting' | 'connected' | 'error', info?: string): void {
    this.statusDot.className = `engram-status-dot engram-status-${state}`;
    const model = this.plugin.settings.model || 'No model';
    const notes = this.plugin.indexer.isReady ? ` · ${this.plugin.indexer.noteCount} notes indexed` : '';
    if (state === 'connected') {
      this.statusLabel.textContent = info || model;
      this.statusLabel.title = `Connected · ${info || model}${notes}`;
    } else if (state === 'error') {
      this.statusLabel.textContent = 'Offline';
      this.statusLabel.title = `${info ?? 'Not connected'}${notes}`;
    } else {
      this.statusLabel.textContent = 'Connecting…';
      this.statusLabel.title = '';
    }
  }

  private updatePermBadge(): void {
    const labels: Record<string, string> = {
      read_only: 'Read',
      read_append: 'Append',
      full_edit: 'Full edit',
    };
    this.permBadge.textContent = labels[this.plugin.settings.editPermission] ?? '?';
  }

  /** The model name lives in the status label; refresh it unless a check is running. */
  private updateProviderBadge(): void {
    if (this.statusDot.hasClass('engram-status-connected')) {
      this.setStatus('connected', this.plugin.settings.model || this.connectedInfo);
    }
  }

  private updatePersonaBadge(): void {
    const persona = this.plugin.settings.personas.find(
      p => p.id === this.plugin.settings.activePersonaId
    );
    this.personaBadge.textContent = persona?.name ?? 'Default';
  }

  async onSettingsUpdate(providerChanged = true): Promise<void> {
    this.updateProviderBadge();
    this.updatePersonaBadge();
    this.updatePermBadge();
    if (providerChanged) await this.checkConnection();
  }

  /**
   * Called by EngramPlugin when chat sessions change due to an external vault sync
   * (i.e., a new/modified/deleted .json file appeared in the chat history folder).
   * Refreshes the session list. If the currently active session was deleted on
   * another device, switches to the most recent remaining session.
   */
  onExternalSessionsChanged(): void {
    if (this.isStreaming) return;
    if (!this.sessionsLoaded) { this.refreshSessionControls(); return; }
    const activeId = this.sessionManager.currentId;
    const activeStillExists = this.plugin.chatSessions.some(s => s.id === activeId);

    if (!activeStillExists && this.plugin.chatSessions.length > 0) {
      // Active session was removed externally — switch to the first available
      const next = this.plugin.chatSessions[0];
      this.switchToSession(next.id);
    } else {
      this.refreshSessionControls();
    }
  }

  // ── Sessions ───────────────────────────────────────────────────────────────

  private switchToSession(id: string): void {
    if (this.isStreaming) return;
    const session = this.sessionManager.switchTo(id);
    if (!session) return;
    this.messages = [...session.messages];
    this.displayMessages = MessageRenderer.buildDisplayMessages(this.messages);
    this.renderMessages();
    this.refreshSessionControls();
  }

  private startNewChat(): void {
    if (this.isStreaming) return;
    this.sessionManager.createAndActivate();
    this.messages = [];
    this.displayMessages = [];
    this.renderMessages();
    this.refreshSessionControls();
    this.inputArea.focus();
  }


  private clearChat(): void {
    if (this.isStreaming) return;
    this.messages = [];
    this.displayMessages = [];
    this.sessionManager.clearCurrentMessages();
    this.renderMessages();
    this.refreshSessionControls();
  }

  private refreshSessionControls(): void {
    if (!this.chatSelectBtn) return;
    const title = this.sessionManager.currentSession?.title ?? 'New chat';
    this.chatSelectBtn.textContent = title;
    this.chatSelectBtn.title = `${title} · Open chat history`;
    this.chatSelectBtn.disabled = this.isStreaming;
  }

  // ── Send ───────────────────────────────────────────────────────────────────

  private async sendMessage(): Promise<void> {
    const text = this.inputArea.value.trim();
    if (!text || this.isStreaming) return;
    // Until the chat is loaded there is no session to save into; keep the text in the box
    if (!this.sessionsLoaded) return;

    this.setStreaming(true);

    this.inputArea.value = '';
    this.inputArea.setCssStyles({ height: 'auto' });

    const apiContent: string | MessageContentPart[] = text;

    const userDisplayMsg: DisplayMessage = { role: 'user', content: text };
    this.displayMessages.push(userDisplayMsg);
    this.messages.push({ role: 'user', content: text });
    userDisplayMsg.sourceIndex = this.messages.length - 1;
    this.sessionManager.updateTitleFromPrompt(text);
    this.sessionManager.save(this.messages);

    this.messageRenderer.appendBubble(userDisplayMsg);
    this.scrollToBottom();

    await this.executeTurn(text, apiContent, userDisplayMsg);
  }

  private async executeTurn(
    textForContext: string,
    apiContent: string | MessageContentPart[],
    userDisplayMsg: DisplayMessage
  ): Promise<void> {
    try {
      this.showContextStatus('Building context…');
      let attachedNotesList: string[] = [];
      const enriched = await this.plugin.contextBuilder.prependSystemMessage(
        this.messages.slice(0, -1),
        textForContext || 'See attachment(s)',
        (s) => this.showContextStatus(s),
        (paths) => { attachedNotesList = paths; }
      );

      if (attachedNotesList.length > 0) {
        const userMsg = this.messages[this.messages.length - 1];
        if (userMsg) {
          userMsg.autoAttachedNotes = attachedNotesList;
        }
        userDisplayMsg.autoAttachedNotes = attachedNotesList;
        this.messageRenderer.finalizeStreamingBubble(userDisplayMsg);
      }

      enriched.push({ role: 'user', content: apiContent });
      this.hideContextStatus();

      const assistantDisplay: DisplayMessage = { role: 'assistant', content: '', streaming: true, toolEvents: [] };
      this.displayMessages.push(assistantDisplay);
      this.messageRenderer.appendBubble(assistantDisplay);

      let finalMessages: ChatMessage[] = enriched;
      let turnFailed = false;

      const onChunk = (chunk: StreamChunk) => {
        if (chunk.type === 'token' && chunk.content) {
          assistantDisplay.content += chunk.content;
          this.messageRenderer.patchStreamingContent(assistantDisplay);
        } else if (chunk.type === 'tool_start') {
          assistantDisplay.toolEvents!.push({ type: 'start', name: chunk.toolName! });
          this.messageRenderer.patchStreamingContent(assistantDisplay);
        } else if (chunk.type === 'tool_end') {
          const evList = assistantDisplay.toolEvents!;
          let last: ToolEvent | undefined;
          for (let i = evList.length - 1; i >= 0; i--) {
            if (evList[i].name === chunk.toolName && evList[i].type === 'start') { last = evList[i]; break; }
          }
          if (!last && evList.length > 0) last = evList[evList.length - 1];
          if (last) { last.type = 'end'; last.result = chunk.toolResult; }
          this.messageRenderer.patchStreamingContent(assistantDisplay);
        } else if (chunk.type === 'error' && chunk.error) {
          assistantDisplay.content = chunk.error;
          assistantDisplay.role = 'error';
          assistantDisplay.streaming = false;
          this.messageRenderer.finalizeStreamingBubble(assistantDisplay);
        } else if (chunk.type === 'notice' && chunk.content) {
          this.setStatus('connected', `${this.connectedInfo} \u00b7 ${chunk.content}`.trim());
        } else if (chunk.type === 'done') {
          assistantDisplay.streaming = false;
          this.messageRenderer.finalizeStreamingBubble(assistantDisplay);
        }
        this.scrollToBottom();
      };

      try {
        const gen = this.plugin.providerFactory.runTurn(enriched, this.plugin.toolExecutor, onChunk);
        for await (const turn of gen) {
          finalMessages = turn.messages;
          if (turn.error) turnFailed = true;
        }
      } catch (e) {
        turnFailed = true;
        assistantDisplay.content = `Error: ${(e as Error).message}`;
        assistantDisplay.role = 'error';
        assistantDisplay.streaming = false;
        this.messageRenderer.finalizeStreamingBubble(assistantDisplay);
      }

      // ── Critical: preserve full message history ──────────────────────────
      // A failed reply is never in newTurnMessages (runTurn does not store it), so the
      // user's message stays saved and the next request is not poisoned.
      const newTurnMessages = finalMessages
        .slice(enriched.length)
        .filter(m => m.role !== 'system');
      const firstNew = this.messages.length;
      this.messages = [...this.messages, ...newTurnMessages];
      // Link the live bubble to its place in the history (used by Regenerate)
      const lastAssistant = lastAssistantIndexFrom(this.messages, firstNew);
      if (lastAssistant !== -1) assistantDisplay.sourceIndex = lastAssistant;

      this.displayMessages = MessageRenderer.buildDisplayMessages(this.messages);
      // The error bubble is shown but not part of the saved conversation
      if (turnFailed || assistantDisplay.role === 'error') this.displayMessages.push(assistantDisplay);
      this.sessionManager.save(this.messages);
    } catch (e) {
      new Notice(`Error: ${(e as Error).message}`);
    } finally {
      this.setStreaming(false);
      this.scrollToBottom();
    }

  }

  // ── Memory ─────────────────────────────────────────────────────────────────

  private async runMemoryExtraction(): Promise<void> {
    if (this.messages.length < 2) {
      new Notice('Not enough conversation to extract from');
      return;
    }
    new Notice('Looking for facts worth remembering…');

    let candidates: string[];
    try {
      candidates = await this.plugin.memoryExtractor.extractCandidates(this.messages.slice(-10));
    } catch (e) {
      new Notice(`Could not extract memories: ${(e as Error).message}`);
      return;
    }
    if (candidates.length === 0) {
      new Notice('Nothing new worth remembering in this conversation');
      return;
    }

    // The user decides what is saved
    const selected = await showMemoryReviewDialog(this.app, candidates);
    if (!selected || selected.length === 0) return;

    const result = await this.plugin.memoryManager.add(selected);
    if (result.status === 'saved') this.showMemoryToast(selected.length);
    else if (result.status === 'failed') new Notice(`Could not save to memory: ${result.message}`);
  }

  private showMemoryToast(count: number): void {
    this.memoryToast.textContent = `Saved ${count} fact${count > 1 ? 's' : ''} to memory`;
    this.memoryToast.setCssStyles({ display: 'block' });
    window.setTimeout(() => { this.memoryToast.setCssStyles({ display: 'none' }); }, 3000);
  }


  // ── Chat switcher ──────────────────────────────────────────────────────────

  private showChatSwitcher(): void {
    new ChatHistoryModal(this.app, {
      getSessions: () => this.plugin.chatSessions,
      getActiveId: () => this.sessionManager.currentId,
      open: (id) => this.switchToSession(id),
      newChat: () => this.startNewChat(),
      rename: (id, title) => {
        this.sessionManager.rename(id, title);
        this.refreshSessionControls();
      },
      setPinned: (id, pinned) => this.sessionManager.setPinned(id, pinned),
      exportChat: (id) => this.exportConversation(id),
      remove: async (id) => {
        const session = this.plugin.chatSessions.find(s => s.id === id);
        if (!session) return false;
        const confirmed = await showConfirmDialog(this.app, {
          title: 'Delete chat',
          message: `Delete "${session.title}"? This cannot be undone.`,
          confirmLabel: 'Delete',
          cancelLabel: 'Cancel',
          danger: true,
        });
        if (!confirmed) return false;
        const next = this.sessionManager.delete(id);
        // Only reload the conversation if the ACTIVE chat was the one deleted
        if (next) {
          this.messages = [...next.messages];
          this.displayMessages = MessageRenderer.buildDisplayMessages(this.messages);
          this.renderMessages();
        }
        this.refreshSessionControls();
        return true;
      },
    }).open();
  }
  // ── Persona switcher ───────────────────────────────────────────────────────

  private showPersonaSwitcher(): void {
    const document = activeDocument;
    document.querySelectorAll('.engram-persona-overlay').forEach(el => el.remove());

    const overlay = createDiv({ cls: 'engram-modal-overlay engram-persona-overlay' });

    const panel = overlay.createDiv({ cls: 'engram-modal' });

    const title = panel.createDiv({ cls: 'engram-modal-title' });
    title.textContent = 'Switch Persona';

    const sub = panel.createDiv({ cls: 'engram-modal-subtitle' });
    sub.textContent = 'Takes effect from the next message.';

    const list = panel.createDiv({ cls: 'engram-undo-list' });

    for (const persona of this.plugin.settings.personas) {
      const item = list.createDiv({ cls: 'engram-undo-item' });
      if (persona.id === this.plugin.settings.activePersonaId) item.setCssStyles({ borderColor: 'var(--color-accent)' });

      const name = item.createSpan({ cls: 'engram-undo-desc' });
      name.textContent = persona.name;

      if (persona.id === this.plugin.settings.activePersonaId) {
        const active = item.createSpan({ cls: 'engram-undo-time' });
        active.textContent = 'active';
      }

      item.addEventListener('click', () => {
        void (async () => {
          this.plugin.settings.activePersonaId = persona.id;
          await this.plugin.saveSettings();
          this.updatePersonaBadge();
          overlay.remove();
          new Notice(`Persona: ${persona.name}`);
        })();
      });
    }

    const closeBtn = panel.createEl('button', { cls: 'engram-modal-cancel' });
    closeBtn.textContent = 'Close';
    closeBtn.setCssStyles({ marginTop: '8px' });
    closeBtn.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

    document.body.appendChild(overlay);
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  /** Export a chat (the open one by default) to a note in the Exports folder. */
  private async exportConversation(id?: string): Promise<void> {
    const isCurrent = !id || id === this.sessionManager.currentId;
    const session = isCurrent
      ? this.sessionManager.currentSession
      : this.plugin.chatSessions.find(s => s.id === id);
    const messages = isCurrent ? this.messages : (session?.messages ?? []);
    if (messages.length === 0) { new Notice('Nothing to export'); return; }
    const title = session?.title ?? 'Conversation';
    const date = new Date().toISOString().slice(0, 10);
    // Sanitize title to remove path-unsafe characters (M-03)
    const sanitizedTitle = title.replace(/[*"\\/<>:|?]/g, '-').trim();
    const path = `Exports/${sanitizedTitle} ${date}.md`;

    let content = `# ${title}\n*Exported ${date}*\n\n`;
    for (const msg of messages.filter(m => m.role !== 'system')) {
      const role = msg.role === 'user' ? '**You**' : '**Engram**';
      const text = typeof msg.content === 'string' ? msg.content : '[attachment]';
      content += `${role}: ${text}\n\n`;
    }

    try {
      await this.app.vault.createFolder('Exports').catch(() => {});
      await this.app.vault.create(path, content);
      new Notice(`Exported to ${path}`);
    } catch (e) {
      new Notice(`Export failed: ${(e as Error).message}`);
    }
  }

  // ── Scope info ─────────────────────────────────────────────────────────────

  private showScopeInfo(): void {
    const { scopeMode, scopeFolders } = this.plugin.settings;
    const msg = scopeMode === 'all'
      ? 'Scope: All vault folders'
      : scopeMode === 'allowlist'
        ? `Allow-only: ${scopeFolders.join(', ') || 'none'}`
        : `Blocked: ${scopeFolders.join(', ') || 'none'}`;
    new Notice(msg);
  }

  // ── Undo panel ────────────────────────────────────────────────────────────

  private showUndoPanel(): void {
    const document = activeDocument;
    const history = this.plugin.toolExecutor.undoHistory;
    if (history.length === 0) { new Notice('Nothing to undo'); return; }

    document.querySelectorAll('.engram-undo-panel-overlay').forEach(el => el.remove());
    const overlay = createDiv({ cls: 'engram-modal-overlay engram-undo-panel-overlay' });

    const panel = overlay.createDiv({ cls: 'engram-modal engram-undo-panel' });

    const title = panel.createDiv({ cls: 'engram-modal-title' });
    title.textContent = 'Undo History';

    const sub = panel.createDiv({ cls: 'engram-modal-subtitle' });
    sub.textContent = 'Click an entry to undo that operation.';

    const list = panel.createDiv({ cls: 'engram-undo-list' });

    [...history].reverse().forEach((entry, ri) => {
      const actualIdx = history.length - 1 - ri;
      const item = list.createDiv({ cls: 'engram-undo-item' });

      const desc = item.createSpan({ cls: 'engram-undo-desc' });
      desc.textContent = entry.description;

      const time = item.createSpan({ cls: 'engram-undo-time' });
      const ago = Math.round((Date.now() - entry.timestamp) / 1000);
      time.textContent = ago < 60 ? `${ago}s ago` : `${Math.round(ago / 60)}m ago`;

      item.addEventListener('click', () => {
        overlay.remove();
        void (async () => {
          const path = await this.plugin.toolExecutor.undoAt(actualIdx);
          new Notice(path ? `Undid: "${entry.description}"` : 'Could not undo');
        })();
      });
    });

    const closeBtn = panel.createEl('button', { cls: 'engram-modal-cancel' });
    closeBtn.textContent = 'Close';
    closeBtn.setCssStyles({ marginTop: '8px' });
    closeBtn.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

    document.body.appendChild(overlay);
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  private renderMessages(): void {
    if (this.displayMessages.length === 0) {
      this.messageRenderer.renderAll(this.displayMessages); // Clear memory/debounces (M-04)
      this.renderWelcome();
      return;
    }
    this.messageRenderer.renderAll(this.displayMessages);
    this.scrollToBottom();
  }

  private renderWelcome(): void {
    const welcome = this.messagesContainer.createDiv('engram-welcome');
    welcome.createDiv({ cls: 'engram-welcome-title', text: 'Engram' });
    welcome.createDiv({ cls: 'engram-welcome-subtitle', text: 'The AI that remembers you' });
  }

  private editMessage(msg: DisplayMessage): void {
    if (this.isStreaming) return;
    // The bubble knows which history entry it shows; no counting of bubbles or roles
    const idx = msg.sourceIndex;
    if (idx === undefined || idx < 0 || idx >= this.messages.length) return;
    if (this.messages[idx].role !== 'user') return;

    this.messages = this.messages.slice(0, idx);
    this.displayMessages = MessageRenderer.buildDisplayMessages(this.messages);
    this.inputArea.value = msg.content;
    this.inputArea.focus();
    this.inputArea.setCssStyles({ height: 'auto' });
    this.inputArea.setCssStyles({ height: this.inputArea.scrollHeight + 'px' });
    this.renderMessages();
    this.sessionManager.save(this.messages);
  }

  private async regenerateMessage(msg: DisplayMessage): Promise<void> {
    if (this.isStreaming) return;
    if (msg.sourceIndex === undefined) return;

    // A turn may contain several assistant/tool messages: go back to the user message that started it
    const mIdx = findTurnUserIndex(this.messages, msg.sourceIndex);
    if (mIdx === -1) return;

    const userMsg = this.messages[mIdx];

    this.messages = this.messages.slice(0, mIdx + 1);
    this.displayMessages = MessageRenderer.buildDisplayMessages(this.messages);
    const userDisplayMsg: DisplayMessage =
      [...this.displayMessages].reverse().find(d => d.role === 'user')
      ?? { role: 'user', content: '', sourceIndex: mIdx };

    this.sessionManager.save(this.messages);
    this.renderMessages();

    this.setStreaming(true);

    let text = '';
    let apiContent: string | MessageContentPart[] = '';
    if (typeof userMsg.content === 'string') {
      text = userMsg.content;
      apiContent = userMsg.content;
    } else if (Array.isArray(userMsg.content)) {
      text = userMsg.content
        .filter(p => p && p.type === 'text' && typeof p.text === 'string')
        .map(p => p.text as string)
        .join('\n');
      apiContent = userMsg.content;
    }

    await this.executeTurn(text, apiContent, userDisplayMsg);
  }
  // ── Helpers ───────────────────────────────────────────────────────────────

  private async openNotes(paths: string[]): Promise<void> {
    for (let i = 0; i < paths.length; i++) {
      const file = this.app.vault.getAbstractFileByPath(paths[i]);
      if (file instanceof TFile) await this.app.workspace.getLeaf('tab').openFile(file, { active: i === 0 });
    }
  }

  private showContextStatus(status: string): void {
    this.contextStatusEl.textContent = status;
    this.contextStatusEl.setCssStyles({ display: 'block' });
  }

  private hideContextStatus(): void {
    this.contextStatusEl.setCssStyles({ display: 'none' });
    this.contextStatusEl.textContent = '';
  }

  private setStreaming(streaming: boolean): void {
    this.isStreaming = streaming;
    this.sendBtn.setCssStyles({ display: streaming ? 'none' : 'flex' });
    this.stopBtn.setCssStyles({ display: streaming ? 'flex' : 'none' });
    this.stopBtn.disabled = false;
    this.inputArea.disabled = streaming;
    this.refreshSessionControls();
    if (!streaming) {
      this.inputArea.focus();
      this.updatePermBadge();
      this.updateProviderBadge();
      this.updatePersonaBadge();
    }
  }

  private scrollToBottom(): void {
    window.requestAnimationFrame(() => {
      this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
    });
  }
}
