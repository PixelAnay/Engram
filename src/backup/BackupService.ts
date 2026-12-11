/**
 * backup/BackupService.ts
 *
 * Copies the memory and every chat into ordinary notes inside a new folder in
 * the vault, so they survive uninstalling the plugin (which deletes its own
 * folder). Settings and API keys are NOT included: they must not end up in a
 * vault that gets synced or shared.
 */

import type { App } from 'obsidian';
import type { ChatMessage, ChatSession } from '../types';

export interface BackupResult {
  /** Vault path of the new backup folder. */
  folder: string;
  chats: number;
  memory: boolean;
}

export function messageText(msg: ChatMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter(p => p && p.type === 'text' && typeof p.text === 'string')
      .map(p => p.text as string)
      .join('\n');
  }
  return '';
}

/** Remove characters that are not allowed in file names, and keep the name short. */
export function safeName(name: string, fallback = 'Chat'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#^[\]]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
}

function join(parent: string, name: string): string {
  const base = parent === '' || parent === '/' ? '' : parent.replace(/\/+$/, '');
  return base ? `${base}/${name}` : name;
}

/** A line in a message that would look like a speaker label gets a leading backslash. */
const LABEL_LINE = /^(?=\*\*(?:You|Engram)\*\*: )/gm;

/**
 * One chat as a readable note. The front matter and the "**You**: / **Engram**:"
 * labels are what the importer reads back, so keep them stable.
 */
export function chatToMarkdown(session: ChatSession): string {
  const lines = [
    '---',
    `engram_id: ${session.id}`,
    `engram_created: ${session.createdAt}`,
    `engram_updated: ${session.updatedAt}`,
    ...(session.pinned ? ['engram_pinned: true'] : []),
    '---',
    `# ${session.title}`,
    `*Started ${new Date(session.createdAt).toLocaleString()} · Last message ${new Date(session.updatedAt).toLocaleString()}*`,
    '',
  ];
  for (const msg of session.messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    const text = messageText(msg).trim();
    if (!text) continue;
    lines.push(`**${msg.role === 'user' ? 'You' : 'Engram'}**: ${text.replace(LABEL_LINE, '\\')}`, '');
  }
  return lines.join('\n');
}
/**
 * Create "<parent>/Engram backup <date time>/" holding Memory.md and one note
 * per chat in Chats/. Never overwrites: a folder or file name already in use
 * gets a numeric suffix. Throws if the backup folder cannot be created.
 */
export async function backupToVault(
  app: App,
  parentFolder: string,
  memoryText: string,
  sessions: ChatSession[],
  now: Date = new Date()
): Promise<BackupResult> {
  const vault = app.vault;
  const exists = (path: string) => vault.getAbstractFileByPath(path) !== null;

  const baseName = `Engram backup ${stamp(now)}`;
  let folder = join(parentFolder, baseName);
  for (let n = 2; exists(folder); n++) folder = join(parentFolder, `${baseName} (${n})`);
  await vault.createFolder(folder);

  const hasMemory = memoryText.trim().length > 0;
  if (hasMemory) await vault.create(join(folder, 'Memory.md'), memoryText);

  const chats = sessions.filter(s => s.messages.some(m => (m.role === 'user' || m.role === 'assistant') && messageText(m).trim()));
  if (chats.length > 0) {
    const chatFolder = join(folder, 'Chats');
    await vault.createFolder(chatFolder);
    const used = new Set<string>();
    for (const session of chats) {
      const prefix = new Date(session.updatedAt).toISOString().slice(0, 10);
      const name = safeName(`${prefix} ${session.title}`);
      let candidate = name;
      for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${name} (${n})`;
      used.add(candidate.toLowerCase());
      await vault.create(join(chatFolder, `${candidate}.md`), chatToMarkdown(session));
    }
  }

  return { folder, chats: chats.length, memory: hasMemory };
}
