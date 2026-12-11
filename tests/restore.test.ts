import { describe, it, expect } from 'vitest';
import { App } from 'obsidian';
import { backupToVault, chatToMarkdown } from '../src/backup/BackupService';
import { readBackup, parseChatNote, isBackupFolderName } from '../src/backup/RestoreService';
import { ChatHistoryStore } from '../src/chat/ChatHistoryStore';
import { ChatSessionService } from '../src/chat/ChatSessionService';
import type { ChatSession } from '../src/types';

const session = (over: Partial<ChatSession> = {}): ChatSession => ({
  id: 'chat-1-abc', title: 'Trip plan', createdAt: 1000, updatedAt: 2000,
  messages: [
    { role: 'user', content: 'Where should I go?' },
    { role: 'assistant', content: 'Try Japan.\n\nSecond paragraph.\n- a list item' },
  ],
  ...over,
});

describe('chat note round trip', () => {
  it('restores id, title, times, pin and messages exactly', () => {
    const s = session({ pinned: true });
    const back = parseChatNote(chatToMarkdown(s))!;
    expect(back).toEqual(s);
  });

  it('keeps a message that contains a speaker label on its own line', () => {
    const tricky = 'I typed this:\n**You**: not a new message\n**Engram**: neither';
    const s = session({ messages: [{ role: 'user', content: tricky }, { role: 'assistant', content: 'ok' }] });
    const back = parseChatNote(chatToMarkdown(s))!;
    expect(back.messages).toEqual(s.messages);
  });

  it('reads Windows line endings', () => {
    const back = parseChatNote(chatToMarkdown(session()).replace(/\n/g, '\r\n'))!;
    expect(back.messages).toHaveLength(2);
    expect(back.title).toBe('Trip plan');
  });

  it('ignores notes that are not Engram chats', () => {
    expect(parseChatNote('# Just a note\n\nhello')).toBeNull();
    expect(parseChatNote('---\ntitle: x\n---\n# y')).toBeNull();
    expect(parseChatNote(chatToMarkdown(session({ messages: [] })))).toBeNull();
  });
});

describe('readBackup', () => {
  it('reads back what backupToVault wrote', async () => {
    const app = new App();
    const a = session();
    const b = session({ id: 'chat-2-def', title: 'Budget' });
    const r = await backupToVault(app as any, '', '# Stored Memories\n- likes tea', [a, b], new Date(2026, 11, 11, 9, 5));

    const got = await readBackup(app as any, r.folder);
    expect(got.memory).toContain('likes tea');
    expect(got.sessions.map(s => s.id).sort()).toEqual(['chat-1-abc', 'chat-2-def']);
    expect(got.skipped).toEqual([]);
  });

  it('lists notes it could not read instead of failing', async () => {
    const app = new App();
    const r = await backupToVault(app as any, '', 'm', [session()], new Date(2026, 11, 11, 9, 5));
    await app.vault.create(`${r.folder}/Chats/stray.md`, '# not a chat');
    const got = await readBackup(app as any, r.folder);
    expect(got.sessions).toHaveLength(1);
    expect(got.skipped).toEqual(['stray.md']);
  });

  it('throws for a missing or empty folder', async () => {
    const app = new App();
    await expect(readBackup(app as any, 'Nope')).rejects.toThrow('not a folder');
    await app.vault.createFolder('Engram backup empty');
    await expect(readBackup(app as any, 'Engram backup empty')).rejects.toThrow('no Engram memory or chats');
  });

  it('recognises backup folder names', () => {
    expect(isBackupFolderName('Engram backup 2026-12-11 09-05')).toBe(true);
    expect(isBackupFolderName('Engram backup 2026-12-11 09-05 (2)')).toBe(true);
    expect(isBackupFolderName('Notes')).toBe(false);
  });
});

describe('ChatSessionService.addImported', () => {
  it('adds new chats, never overwrites an existing one, and saves them', async () => {
    const app = new App();
    const store = new ChatHistoryStore(app as any, '.obsidian/plugins/engram-chat/chats');
    await store.initialize();
    let changed = 0;
    const service = new ChatSessionService(store, { onChanged: () => { changed++; } });
    service.sessions = [session({ title: 'Mine, edited since' })];

    const added = service.addImported([session({ title: 'Old copy' }), session({ id: 'chat-2-def', title: 'Budget' })]);
    expect(added).toBe(1);
    expect(changed).toBe(1);
    expect(service.sessions.find(s => s.id === 'chat-1-abc')!.title).toBe('Mine, edited since');

    await service.flushAll();
    expect(await store.exists('chat-2-def')).toBe(true);
    expect(await store.exists('chat-1-abc')).toBe(false); // the existing one was not rewritten
  });

  it('does not signal a change when nothing was added', () => {
    let changed = 0;
    const service = new ChatSessionService({} as any, { onChanged: () => { changed++; } });
    service.sessions = [session()];
    expect(service.addImported([session()])).toBe(0);
    expect(changed).toBe(0);
  });
});
