/**
 * ChatHistoryStore.ts
 *
 * Persists each chat session as an individual JSON file inside a folder owned
 * by the plugin itself (inside .obsidian/plugins/<id>/chats), never inside a
 * visible vault folder. This uses the vault adapter (raw filesystem access),
 * not the vault's note API, so chat files never show up in the file explorer,
 * are never indexed as notes, and never fire vault 'create'/'modify'/'delete'
 * events.
 */

import { normalizePath } from 'obsidian';
import type { App } from 'obsidian';
import type { ChatSession, ChatMessage } from '../types';

/** Current on-disk schema version. Increment when the shape of ChatSession changes. */
const SCHEMA_VERSION = 1;

export class ChatHistoryStore {
  private app: App;
  private folderPath: string;

  constructor(app: App, folderPath: string) {
    this.app = app;
    this.folderPath = normalizePath(folderPath);
  }

  /** Current storage folder (relative to the vault root, normalized). */
  get path(): string {
    return this.folderPath;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /** Ensure the storage folder exists. Call once on plugin load. */
  async initialize(): Promise<void> {
    await this.ensureFolder();
  }

  async loadAll(): Promise<ChatSession[]> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(this.folderPath))) return [];

    const sessions: ChatSession[] = [];
    const { files } = await adapter.list(this.folderPath);

    for (const filePath of files) {
      if (!filePath.endsWith('.json')) continue;

      try {
        let raw = '';
        try {
          raw = await adapter.read(filePath);
          const parsed: unknown = JSON.parse(raw);
          const session = this.deserialize(parsed);
          if (session) {
            sessions.push(session);
            continue;
          }
          throw new Error('invalid session shape');
        } catch (e) {
          console.warn(`[Engram] Primary file "${filePath}" corrupt, attempting recovery from .bak:`, e);
          const bakPath = `${filePath}.bak`;
          if (await adapter.exists(bakPath)) {
            raw = await adapter.read(bakPath);
            const parsed: unknown = JSON.parse(raw);
            const session = this.deserialize(parsed);
            if (session) {
              sessions.push(session);
              // Restore backup to primary location
              await adapter.write(filePath, raw);
              continue;
            }
          }
          throw e; // rethrow if backup recovery also fails
        }
      } catch (e) {
        console.warn(`[Engram] ChatHistoryStore: skipping corrupt file "${filePath}":`, e);
      }
    }

    return sessions;
  }

  async save(session: ChatSession): Promise<void> {
    await this.ensureFolder();
    const adapter = this.app.vault.adapter;
    const filePath = this.sessionPath(session.id);

    if (await adapter.exists(filePath)) {
      // Create backup copy of existing file before writing to protect against corruption
      try {
        const current = await adapter.read(filePath);
        if (current && current.trim().length > 0) {
          await adapter.write(`${filePath}.bak`, current);

          // Preserve original session createdAt timestamp if available
          try {
            const parsed = JSON.parse(current) as { createdAt?: unknown } | null;
            if (parsed && typeof parsed.createdAt === 'number') {
              session.createdAt = Math.min(session.createdAt, parsed.createdAt);
            }
          } catch {
            // Ignore parse errors
          }
        }
      } catch (err) {
        console.warn(`[Engram] Failed to create session backup for ${session.id}:`, err);
      }
    }

    const content = JSON.stringify(this.serialize(session), null, 2);
    await adapter.write(filePath, content);
  }

  /** Delete the stored file for a session (and its backup, if any). */
  async delete(id: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const filePath = this.sessionPath(id);
    if (await adapter.exists(filePath)) await adapter.remove(filePath);
    const bakPath = `${filePath}.bak`;
    if (await adapter.exists(bakPath)) await adapter.remove(bakPath);
  }

  /** Load and parse a single session file by ID. Returns null if missing/corrupt. */
  async loadOne(id: string): Promise<ChatSession | null> {
    const adapter = this.app.vault.adapter;
    const filePath = this.sessionPath(id);
    if (!(await adapter.exists(filePath))) return null;

    try {
      const raw = await adapter.read(filePath);
      return this.deserialize(JSON.parse(raw));
    } catch (e) {
      console.warn(`[Engram] ChatHistoryStore: failed to load session "${id}":`, e);
      return null;
    }
  }

  /** Returns true if the stored file for the given ID exists. */
  async exists(id: string): Promise<boolean> {
    return this.app.vault.adapter.exists(this.sessionPath(id));
  }

  // ── Private ────────────────────────────────────────────────────────────────

  private sessionPath(id: string): string {
    return normalizePath(`${this.folderPath}/${id}.json`);
  }

  /** Create the folder and every missing parent (e.g. "AI/Chats" needs "AI" first). */
  private async ensureFolder(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(this.folderPath)) return;
    let current = '';
    for (const segment of this.folderPath.split('/')) {
      if (!segment) continue;
      current = current ? `${current}/${segment}` : segment;
      if (await adapter.exists(current)) continue;
      try {
        await adapter.mkdir(current);
      } catch {
        // Folder may have been created concurrently — that's fine.
      }
    }
  }

  /** Serialize a session to a plain JSON-safe object with schema version. */
  private serialize(session: ChatSession): Record<string, unknown> {
    return {
      schemaVersion: SCHEMA_VERSION,
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      ...(session.pinned ? { pinned: true } : {}),
      messages: session.messages,
    };
  }

  /**
   * Deserialize and validate a raw parsed object into a `ChatSession`.
   * Returns null if the shape is invalid.
   */
  private deserialize(input: unknown): ChatSession | null {
    const raw = input as Record<string, unknown> | null;
    if (!raw || typeof raw.id !== 'string' || !Array.isArray(raw.messages)) return null;

    // Validate and sanitize the messages structure to filter out nulls/malformed shapes
    const sanitizedMessages: ChatMessage[] = [];
    for (const entry of raw.messages as unknown[]) {
      const msg = entry as Partial<ChatMessage> | null;
      if (
        msg &&
        typeof msg === 'object' &&
        typeof msg.role === 'string' &&
        ['user', 'assistant', 'system', 'tool'].includes(msg.role)
      ) {
        sanitizedMessages.push({
          role: msg.role,
          content: msg.content ?? '',
          ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
          ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
          ...(msg.name ? { name: msg.name } : {}),
          ...(msg.attachments ? { attachments: msg.attachments } : {}),
          ...(msg.autoAttachedNotes ? { autoAttachedNotes: msg.autoAttachedNotes } : {}),
        });
      }
    }

    return {
      schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
      id: raw.id,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'New chat',
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      ...(raw.pinned === true ? { pinned: true } : {}),
      messages: sanitizedMessages,
    };
  }
}
