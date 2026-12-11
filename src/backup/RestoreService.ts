/**
 * backup/RestoreService.ts
 *
 * Reads a folder made by BackupService back into memory text and chat sessions.
 * It only reads; the caller decides what to add, so nothing is overwritten here.
 */

import { TFile, TFolder, type App } from 'obsidian';
import type { ChatMessage, ChatSession } from '../types';

export interface BackupContents {
  /** Text of Memory.md ('' when the backup has none). */
  memory: string;
  sessions: ChatSession[];
  /** Notes in Chats/ that are not Engram chat notes (edited, or foreign). */
  skipped: string[];
}

const LABEL = /^\*\*(You|Engram)\*\*: ?(.*)$/;
const ESCAPED_LABEL = /^\\(?=\*\*(?:You|Engram)\*\*: )/gm;

/** True for the folder BackupService creates (name starts with "Engram backup"). */
export function isBackupFolderName(name: string): boolean {
  return name.startsWith('Engram backup');
}

/**
 * Parse one chat note. Returns null when it has no Engram id, or no messages.
 * Tool calls and system messages are not part of a backup and are not restored.
 */
export function parseChatNote(text: string): ChatSession | null {
  const norm = text.replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(norm);
  if (!fm) return null;

  const field = (name: string): string | undefined =>
    new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'm').exec(fm[1])?.[1];
  const id = field('engram_id');
  if (!id) return null;
  const num = (v: string | undefined, fallback: number): number => {
    const n = v === undefined ? NaN : Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  const body = norm.slice(fm[0].length);
  const lines = body.split('\n');
  let title = 'Restored chat';
  let start = 0;
  if (lines[0]?.startsWith('# ')) { title = lines[0].slice(2).trim() || title; start = 1; }
  // The "*Started … · Last message …*" line is only for people
  if (/^\*Started /.test(lines[start] ?? '')) start++;

  const messages: ChatMessage[] = [];
  let role: 'user' | 'assistant' | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (!role) return;
    const content = buf.join('\n').trim().replace(ESCAPED_LABEL, '');
    if (content) messages.push({ role, content });
  };
  for (const line of lines.slice(start)) {
    const m = LABEL.exec(line);
    if (m) {
      flush();
      role = m[1] === 'You' ? 'user' : 'assistant';
      buf = [m[2]];
    } else if (role) {
      buf.push(line);
    }
  }
  flush();
  if (messages.length === 0) return null;

  const now = Date.now();
  const createdAt = num(field('engram_created'), now);
  return {
    id,
    title,
    createdAt,
    updatedAt: num(field('engram_updated'), createdAt),
    ...(field('engram_pinned') === 'true' ? { pinned: true } : {}),
    messages,
  };
}

/** Read a backup folder. Throws when the folder is missing or holds no backup data. */
export async function readBackup(app: App, folderPath: string): Promise<BackupContents> {
  const folder = app.vault.getAbstractFileByPath(folderPath);
  if (!(folder instanceof TFolder)) throw new Error(`"${folderPath}" is not a folder in this vault.`);

  let memory = '';
  const memoryFile = app.vault.getAbstractFileByPath(`${folderPath}/Memory.md`);
  if (memoryFile instanceof TFile) memory = await app.vault.read(memoryFile);

  const sessions: ChatSession[] = [];
  const skipped: string[] = [];
  const chatFolder = app.vault.getAbstractFileByPath(`${folderPath}/Chats`);
  if (chatFolder instanceof TFolder) {
    for (const child of chatFolder.children) {
      if (!(child instanceof TFile) || child.extension !== 'md') continue;
      const session = parseChatNote(await app.vault.read(child));
      if (session) sessions.push(session);
      else skipped.push(child.name);
    }
  }

  if (!memory.trim() && sessions.length === 0) {
    throw new Error('This folder has no Engram memory or chats to import.');
  }
  return { memory, sessions, skipped };
}
