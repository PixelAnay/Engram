/**
 * memory/MemoryManager.ts
 *
 * Manages the persistent memory file (Memory.md). The file lives in the
 * plugin's own folder, next to the chat history, never in a visible vault
 * folder. It is read and written through the vault adapter (raw filesystem
 * access), so it never shows up in the file explorer, is never indexed as a
 * note, and the AI's note tools cannot reach it.
 *
 * Safety rules (see PLAN-memory-chat-integrity.md):
 *  - The file is NEVER rebuilt. Every operation edits only its own lines, on
 *    the latest on-disk text, inside one serialized queue (memoryFormat.ts).
 *  - Nothing is ever trimmed from the file. The token budget only limits what is
 *    sent to the model (see context.ts).
 *  - After each edit an invariant check confirms only the target lines changed;
 *    if not, the original text is left on disk unchanged.
 *  - No write happens before the workspace layout is ready.
 */

import { Notice } from 'obsidian';
import type { App } from 'obsidian';
import {
  addEntries,
  updateEntry,
  removeEntry,
  removeAllEntries,
  parseEntries,
  verifyOnlyTargetChanged,
  normalizeFact,
  buildTemplate,
  type MemoryOp,
} from './memoryFormat';

export interface MemoryEntry {
  id: string;
  fact: string;
  date: string; // ISO date string YYYY-MM-DD
}

export interface ParsedMemory {
  entries: MemoryEntry[];
  raw: string;
}

export type MemoryOpResult =
  | { ok: true; ids?: string[] }
  | { ok: false; reason: 'not_found' | 'invalid' | 'invariant' | 'error'; message?: string };

export type AddResult =
  | { status: 'saved'; ids: string[] }
  | { status: 'noop' }
  | { status: 'failed'; message: string };

export class MemoryManager {
  private app: App;
  private filePath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private ready = false;
  private resolveReady!: () => void;
  private readyPromise: Promise<void>;

  /** @param filePath Path of the memory file relative to the vault root (inside the plugin folder). */
  constructor(app: App, filePath: string) {
    this.app = app;
    this.filePath = filePath;
    this.readyPromise = new Promise<void>(resolve => { this.resolveReady = resolve; });
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  get isReady(): boolean {
    return this.ready;
  }

  /** Call once from workspace.onLayoutReady. Until then no memory write can run. */
  markReady(): void {
    if (this.ready) return;
    this.ready = true;
    this.resolveReady();
  }

  get path(): string {
    return this.filePath;
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = async () => {
      await this.readyPromise;
      return op();
    };
    const nextOp = this.writeQueue.then(run, run);
    this.writeQueue = nextOp.catch(() => {});
    return nextOp;
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  /** The full memory file as text ('' if there is no file yet). */
  async load(): Promise<string> {
    const adapter = this.app.vault.adapter;
    try {
      if (!(await adapter.exists(this.filePath))) return '';
      return await adapter.read(this.filePath);
    } catch (e) {
      console.warn('[Engram] Could not read the memory file:', e);
      return '';
    }
  }

  /** Parse the memory file into entries. Read-only. */
  async parse(): Promise<ParsedMemory> {
    const raw = await this.load();
    return { entries: parseEntries(raw).map(e => ({ id: e.id, fact: e.fact, date: e.date })), raw };
  }

  // ── Write operations ──────────────────────────────────────────────────────

  /** Add facts as new entries. Creates the file from the template if needed. */
  add(facts: string[]): Promise<AddResult> {
    return this.enqueue(async () => {
      try {
        const normalized = facts.map(normalizeFact).filter(Boolean);
        if (normalized.length === 0) return { status: 'noop' } as AddResult;
        const res = await this.applyEdit({ type: 'add', count: normalized.length }, current => {
          const r = addEntries(current, normalized, new Date().toISOString().slice(0, 10));
          return { text: r.text, ids: r.added.map(a => a.id), count: r.added.length };
        });
        if (!res.ok) return { status: 'failed', message: res.message ?? res.reason } as AddResult;
        return { status: 'saved', ids: res.ids ?? [] } as AddResult;
      } catch (e) {
        return { status: 'failed', message: (e as Error).message } as AddResult;
      }
    });
  }

  /** Replace the text of exactly one entry. */
  update(id: string, fact: string): Promise<MemoryOpResult> {
    return this.enqueue(async () => {
      const normalized = normalizeFact(fact);
      if (!id || !normalized) return { ok: false, reason: 'invalid' } as MemoryOpResult;
      return this.applyEdit({ type: 'update', id }, text => {
        const out = updateEntry(text, id, normalized);
        return out === null ? null : { text: out };
      });
    });
  }

  /** Remove exactly one entry. */
  remove(id: string): Promise<MemoryOpResult> {
    return this.enqueue(async () => {
      if (!id) return { ok: false, reason: 'invalid' } as MemoryOpResult;
      return this.applyEdit({ type: 'remove', id }, text => {
        const out = removeEntry(text, id);
        return out === null ? null : { text: out };
      });
    });
  }

  /** True only if an entry was actually removed from the file. */
  async forget(entryId: string): Promise<boolean> {
    return (await this.remove(entryId)).ok;
  }

  /** Remove every entry line. Headings and free text stay. */
  clearAll(): Promise<MemoryOpResult> {
    return this.enqueue(async () => {
      if (!(await this.app.vault.adapter.exists(this.filePath))) return { ok: true } as MemoryOpResult;
      return this.applyEdit({ type: 'clear' }, text => ({ text: removeAllEntries(text) }));
    });
  }

  /**
   * Replace the whole file with text the user typed in the memory editor.
   * This is an explicit user edit, so it is not subject to the line invariant.
   */
  saveRaw(text: string): Promise<MemoryOpResult> {
    return this.enqueue(async () => {
      try {
        await this.ensureFolder();
        await this.app.vault.adapter.write(this.filePath, text);
        return { ok: true } as MemoryOpResult;
      } catch (e) {
        return { ok: false, reason: 'error', message: (e as Error).message } as MemoryOpResult;
      }
    });
  }

  /** Text for the memory editor: the file, or the template when none exists yet. */
  async loadForEditing(): Promise<string> {
    return (await this.load()) || buildTemplate();
  }

  /**
   * Apply `transform` to the latest on-disk text and write the result,
   * verifying the invariant first. A missing file starts from the template.
   */
  private async applyEdit(
    op: MemoryOp,
    transform: (current: string) => { text: string; ids?: string[]; count?: number } | null
  ): Promise<MemoryOpResult> {
    try {
      const exists = await this.app.vault.adapter.exists(this.filePath);
      if (!exists && op.type !== 'add') return { ok: false, reason: 'not_found' };
      const current = exists ? await this.app.vault.adapter.read(this.filePath) : buildTemplate();

      const r = transform(current);
      if (r === null) return { ok: false, reason: 'not_found' };
      if (r.text === current) return op.type === 'add' ? { ok: false, reason: 'invalid' } : { ok: true };

      const checkOp: MemoryOp = op.type === 'add' ? { type: 'add', count: r.count ?? 0 } : op;
      if (!verifyOnlyTargetChanged(current, r.text, checkOp)) {
        console.error('[Engram] Memory edit rejected: it would have changed lines outside the target.');
        new Notice('Engram: a memory edit was blocked because it would have changed other content. Your memory was not modified.');
        return { ok: false, reason: 'invariant' };
      }

      await this.ensureFolder();
      await this.app.vault.adapter.write(this.filePath, r.text);
      return { ok: true, ids: r.ids };
    } catch (e) {
      return { ok: false, reason: 'error', message: (e as Error).message };
    }
  }

  private async ensureFolder(): Promise<void> {
    const idx = this.filePath.lastIndexOf('/');
    if (idx <= 0) return;
    const folder = this.filePath.slice(0, idx);
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
  }
}
