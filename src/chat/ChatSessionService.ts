/**
 * chat/ChatSessionService.ts
 *
 * Owns the in-memory list of chat sessions and keeps it consistent with the
 * JSON files in the plugin's own storage folder:
 *  - debounced per-session saves, with flush on switch / close / quit / unload
 *  - empty sessions stay in memory (and in the UI) but have no file
 */

import type { ChatSession } from '../types';
import type { ChatHistoryStore } from './ChatHistoryStore';

export interface ChatSessionServiceOptions {
  debounceMs?: number;
  /** Called when the session list changed for reasons other than the active view's own edits. */
  onChanged: () => void;
}

export class ChatSessionService {
  sessions: ChatSession[] = [];

  private timers = new Map<string, number>();
  private pending = new Map<string, ChatSession>();
  private debounceMs: number;

  constructor(
    private store: ChatHistoryStore,
    private opts: ChatSessionServiceOptions
  ) {
    this.debounceMs = opts.debounceMs ?? 800;
  }

  private sort(): void {
    this.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  // ── Writes from the UI ────────────────────────────────────────────────────

  /**
   * Upsert a session in memory and schedule a debounced write to its storage file.
   * Empty sessions (no messages) are kept in memory for the UI but have no file.
   */
  upsert(session: ChatSession): void {
    const withTouch = { ...session, updatedAt: session.updatedAt || Date.now() };
    const idx = this.sessions.findIndex(s => s.id === session.id);
    if (idx >= 0) this.sessions[idx] = withTouch;
    else this.sessions.push(withTouch);
    this.sort();

    if (!withTouch.messages || withTouch.messages.length === 0) {
      this.cancelPending(session.id);
      this.store.delete(session.id).catch(() => {});
      return;
    }

    this.pending.set(session.id, withTouch);
    const existing = this.timers.get(session.id);
    if (existing) window.clearTimeout(existing);
    this.timers.set(session.id, window.setTimeout(() => { void this.persist(session.id); }, this.debounceMs));
  }

  /** Remove a session from memory and permanently delete its file. */
  remove(id: string): void {
    this.cancelPending(id);
    this.sessions = this.sessions.filter(s => s.id !== id);
    this.store.delete(id)
      .catch(e => console.error(`[Engram] Failed to delete session "${id}":`, e));
    this.opts.onChanged();
  }

  private cancelPending(id: string): void {
    const timer = this.timers.get(id);
    if (timer) window.clearTimeout(timer);
    this.timers.delete(id);
    this.pending.delete(id);
  }

  private async persist(id: string): Promise<void> {
    const timer = this.timers.get(id);
    if (timer) window.clearTimeout(timer);
    this.timers.delete(id);
    const session = this.pending.get(id);
    if (!session) return;
    this.pending.delete(id);
    try {
      await this.store.save(session);
    } catch (e) {
      console.error(`[Engram] Failed to save session "${id}":`, e);
    }
  }

  /** Write one session's pending changes right now. */
  flush(id: string): Promise<void> {
    return this.persist(id);
  }

  /** Write every pending change right now (view close, quit, unload). */
  async flushAll(): Promise<void> {
    await Promise.all([...this.pending.keys()].map(id => this.persist(id)));
  }

  hasPending(id?: string): boolean {
    return id === undefined ? this.pending.size > 0 : this.pending.has(id);
  }

  /**
   * Add chats restored from a backup. A chat whose id already exists is left
   * alone (never overwritten). Returns how many were added.
   */
  addImported(imported: ChatSession[]): number {
    const have = new Set(this.sessions.map(s => s.id));
    let added = 0;
    for (const session of imported) {
      if (have.has(session.id)) continue;
      have.add(session.id);
      this.upsert(session);
      added++;
    }
    if (added > 0) this.opts.onChanged();
    return added;
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  /** Load every session from storage into memory. Called once on plugin load. */
  async loadAll(): Promise<number> {
    const fromDisk = await this.store.loadAll();
    this.sessions = [...fromDisk];
    this.sort();
    this.opts.onChanged();
    return fromDisk.length;
  }
}
