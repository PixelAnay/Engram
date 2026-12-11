/**
 * ui/ChatHistoryModal.ts
 *
 * Chat history explorer: search, date groups, pinning, and a read-only preview
 * of the selected chat with Open / Rename / Pin / Export / Delete.
 * Keyboard: ↑/↓ select, Enter open, Esc close (from the search box).
 */

import { App, Modal, setIcon } from 'obsidian';
import type { ChatMessage, ChatSession } from '../types';

export interface ChatHistoryActions {
  /** Current sessions (newest first). Called again after every change. */
  getSessions(): ChatSession[];
  getActiveId(): string;
  open(id: string): void;
  newChat(): void;
  rename(id: string, title: string): void;
  setPinned(id: string, pinned: boolean): void;
  exportChat(id: string): Promise<void>;
  /** Asks for confirmation; resolves true when the chat was deleted. */
  remove(id: string): Promise<boolean>;
}

const DAY = 24 * 60 * 60 * 1000;
const PREVIEW_CHARS = 600;
/** Below this modal width the preview pane is hidden and a click opens the chat. */
const NARROW_QUERY = '(max-width: 640px)';

function messageText(msg: ChatMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter(p => p && p.type === 'text' && typeof p.text === 'string')
      .map(p => p.text as string)
      .join('\n');
  }
  return '';
}

function visibleMessages(session: ChatSession): ChatMessage[] {
  return session.messages.filter(m => (m.role === 'user' || m.role === 'assistant') && messageText(m).trim());
}

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function groupLabel(session: ChatSession, now: number): string {
  if (session.pinned) return 'Pinned';
  const today = startOfDay(now);
  const t = session.updatedAt;
  if (t >= today) return 'Today';
  if (t >= today - DAY) return 'Yesterday';
  if (t >= today - 6 * DAY) return 'Previous 7 days';
  if (t >= today - 29 * DAY) return 'Previous 30 days';
  return 'Older';
}

function shortTime(t: number, now: number): string {
  const d = new Date(t);
  if (t >= startOfDay(now)) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (new Date(now).getFullYear() === d.getFullYear()) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

function fullTime(t: number): string {
  return new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export class ChatHistoryModal extends Modal {
  private query = '';
  private selectedId = '';
  private filtered: ChatSession[] = [];
  private searchEl!: HTMLInputElement;
  private listEl!: HTMLElement;
  private previewEl!: HTMLElement;
  private countEl!: HTMLElement;
  private narrow: MediaQueryList;

  constructor(app: App, private actions: ChatHistoryActions) {
    super(app);
    this.narrow = window.matchMedia(NARROW_QUERY);
  }

  onOpen(): void {
    this.modalEl.addClass('engram-history-modal');
    this.titleEl.setText('Chat history');
    this.contentEl.empty();
    this.contentEl.addClass('engram-history');

    // ── Toolbar ──────────────────────────────────────────────────────────────
    const toolbar = this.contentEl.createDiv('engram-history-toolbar');
    const searchWrap = toolbar.createDiv('engram-history-search');
    setIcon(searchWrap.createSpan('engram-history-search-icon'), 'search');
    this.searchEl = searchWrap.createEl('input', {
      type: 'text',
      attr: { placeholder: 'Search titles and messages…', 'aria-label': 'Search chats' },
    });
    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value.trim().toLowerCase();
      this.refresh();
    });
    this.searchEl.addEventListener('keydown', e => this.onSearchKey(e));

    this.countEl = toolbar.createSpan('engram-history-count');

    const newBtn = toolbar.createEl('button', { cls: 'engram-history-new', text: 'New chat' });
    setIcon(newBtn.createSpan({ cls: 'engram-history-btn-icon', prepend: true }), 'plus');
    newBtn.addEventListener('click', () => { this.actions.newChat(); this.close(); });

    // ── Body: list + preview ─────────────────────────────────────────────────
    const body = this.contentEl.createDiv('engram-history-body');
    this.listEl = body.createDiv({ cls: 'engram-history-list', attr: { role: 'listbox' } });
    this.previewEl = body.createDiv('engram-history-preview');

    this.selectedId = this.actions.getActiveId();
    this.refresh();
    window.setTimeout(() => this.searchEl.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  // ── Data ─────────────────────────────────────────────────────────────────

  private matches(session: ChatSession): boolean {
    if (!this.query) return true;
    if (session.title.toLowerCase().includes(this.query)) return true;
    return session.messages.some(m => messageText(m).toLowerCase().includes(this.query));
  }

  /** Pinned first, then newest first. Chats with no messages are left out. */
  private computeFiltered(): ChatSession[] {
    return this.actions.getSessions()
      .filter(s => s.messages.length > 0 && this.matches(s))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
  }

  private refresh(): void {
    this.filtered = this.computeFiltered();
    if (!this.filtered.some(s => s.id === this.selectedId)) {
      this.selectedId = this.filtered[0]?.id ?? '';
    }
    const total = this.actions.getSessions().filter(s => s.messages.length > 0).length;
    this.countEl.setText(this.query ? `${this.filtered.length} of ${total}` : `${total} chat${total === 1 ? '' : 's'}`);
    this.renderList();
    this.renderPreview();
  }

  // ── List ─────────────────────────────────────────────────────────────────

  private renderList(): void {
    this.listEl.empty();
    if (this.filtered.length === 0) {
      this.listEl.createDiv({
        cls: 'engram-history-empty',
        text: this.query ? 'No chats match your search.' : 'No saved chats yet.',
      });
      return;
    }

    const now = Date.now();
    const activeId = this.actions.getActiveId();
    let currentGroup = '';

    for (const session of this.filtered) {
      const group = groupLabel(session, now);
      if (group !== currentGroup) {
        currentGroup = group;
        this.listEl.createDiv({ cls: 'engram-history-group', text: group });
      }

      const row = this.listEl.createDiv({
        cls: 'engram-history-row',
        attr: { role: 'option', 'data-id': session.id, 'aria-selected': String(session.id === this.selectedId) },
      });
      if (session.id === this.selectedId) row.addClass('is-selected');

      const top = row.createDiv('engram-history-row-top');
      if (session.pinned) setIcon(top.createSpan('engram-history-pin'), 'pin');
      top.createSpan({ cls: 'engram-history-row-title', text: session.title });
      if (session.id === activeId) top.createSpan({ cls: 'engram-history-tag', text: 'open' });

      const count = visibleMessages(session).length;
      row.createDiv({
        cls: 'engram-history-row-meta',
        text: `${shortTime(session.updatedAt, now)} · ${count} message${count === 1 ? '' : 's'}`,
      });

      row.addEventListener('click', () => {
        if (this.narrow.matches) { this.openChat(session.id); return; }
        this.select(session.id);
      });
      row.addEventListener('dblclick', () => this.openChat(session.id));
    }
  }

  private select(id: string): void {
    this.selectedId = id;
    this.listEl.querySelectorAll('.engram-history-row').forEach(el => {
      const on = (el as HTMLElement).dataset.id === id;
      el.toggleClass('is-selected', on);
      el.setAttribute('aria-selected', String(on));
      if (on) (el as HTMLElement).scrollIntoView({ block: 'nearest' });
    });
    this.renderPreview();
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.filtered.length === 0) return;
      const idx = this.filtered.findIndex(s => s.id === this.selectedId);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = (idx + step + this.filtered.length) % this.filtered.length;
      this.select(this.filtered[next].id);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (this.selectedId) this.openChat(this.selectedId);
    }
  }

  private openChat(id: string): void {
    this.actions.open(id);
    this.close();
  }

  // ── Preview ──────────────────────────────────────────────────────────────

  private renderPreview(): void {
    this.previewEl.empty();
    const session = this.filtered.find(s => s.id === this.selectedId);
    if (!session) {
      this.previewEl.createDiv({ cls: 'engram-history-empty', text: 'Select a chat to preview it.' });
      return;
    }

    const head = this.previewEl.createDiv('engram-history-preview-head');
    const titleEl = head.createDiv({ cls: 'engram-history-preview-title', text: session.title });
    const msgs = visibleMessages(session);
    head.createDiv({
      cls: 'engram-history-preview-meta',
      text: `Started ${fullTime(session.createdAt)} · Last message ${fullTime(session.updatedAt)} · ${msgs.length} messages`,
    });

    const bar = head.createDiv('engram-history-actions');
    const button = (label: string, icon: string, onClick: () => void, cls = ''): HTMLButtonElement => {
      const b = bar.createEl('button', { cls: `engram-history-action ${cls}`.trim(), attr: { title: label } });
      setIcon(b.createSpan('engram-history-btn-icon'), icon);
      b.createSpan({ text: label });
      b.addEventListener('click', onClick);
      return b;
    };

    button('Open', 'message-square', () => this.openChat(session.id), 'mod-primary');
    button('Rename', 'pencil', () => this.startRename(session, titleEl));
    button(session.pinned ? 'Unpin' : 'Pin', session.pinned ? 'pin-off' : 'pin', () => {
      this.actions.setPinned(session.id, !session.pinned);
      this.refresh();
    });
    button('Export', 'file-output', () => { void this.actions.exportChat(session.id); });
    button('Delete', 'trash-2', () => {
      void (async () => {
        if (await this.actions.remove(session.id)) this.refresh();
      })();
    }, 'mod-danger');

    const transcript = this.previewEl.createDiv('engram-history-transcript');
    for (const m of msgs) {
      const item = transcript.createDiv(`engram-history-msg is-${m.role}`);
      item.createDiv({ cls: 'engram-history-msg-role', text: m.role === 'user' ? 'You' : 'Engram' });
      const text = messageText(m).trim();
      item.createDiv({
        cls: 'engram-history-msg-text',
        text: text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text,
      });
    }
  }

  private startRename(session: ChatSession, titleEl: HTMLElement): void {
    const input = createEl('input', { type: 'text', cls: 'engram-history-rename' });
    input.value = session.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const title = input.value.trim();
      if (save && title && title !== session.title) this.actions.rename(session.id, title);
      this.refresh();
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }
}
