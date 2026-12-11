import { describe, it, expect } from 'vitest';
import { App } from 'obsidian';
import { backupToVault, safeName } from '../src/backup/BackupService';
import { ChatHistoryStore } from '../src/chat/ChatHistoryStore';
import type { ChatSession } from '../src/types';

const chat = (id: string, title: string, text = 'hello'): ChatSession => ({
  id, title, createdAt: 1, updatedAt: Date.UTC(2026, 11, 11, 12),
  messages: [
    { role: 'user', content: text },
    { role: 'assistant', content: 'hi there' },
  ],
});

const NOW = new Date(2026, 11, 11, 9, 5);

describe('backupToVault', () => {
  it('creates a dated folder with Memory.md and one note per chat', async () => {
    const app = new App();
    await app.vault.createFolder('Archive');
    const r = await backupToVault(app as any, 'Archive', '# Memory\n- likes tea', [chat('a', 'Trip plan'), chat('b', 'Budget')], NOW);

    expect(r).toEqual({ folder: 'Archive/Engram backup 2026-12-11 09-05', chats: 2, memory: true });
    const files = app.vault.getFiles().map(f => f.path).sort();
    expect(files).toEqual([
      'Archive/Engram backup 2026-12-11 09-05/Chats/2026-12-11 Budget.md',
      'Archive/Engram backup 2026-12-11 09-05/Chats/2026-12-11 Trip plan.md',
      'Archive/Engram backup 2026-12-11 09-05/Memory.md',
    ]);
    const note = await app.vault.read(app.vault.getAbstractFileByPath('Archive/Engram backup 2026-12-11 09-05/Chats/2026-12-11 Trip plan.md') as any);
    expect(note).toContain('# Trip plan');
    expect(note).toContain('**You**: hello');
    expect(note).toContain('**Engram**: hi there');
  });

  it('works from the vault root', async () => {
    const app = new App();
    const r = await backupToVault(app as any, '', 'm', [], NOW);
    expect(r.folder).toBe('Engram backup 2026-12-11 09-05');
  });

  it('never overwrites: a second backup in the same minute gets a suffix', async () => {
    const app = new App();
    const a = await backupToVault(app as any, '', 'm', [chat('a', 'X')], NOW);
    const b = await backupToVault(app as any, '', 'm', [chat('a', 'X')], NOW);
    expect(b.folder).toBe(`${a.folder} (2)`);
  });

  it('gives chats with the same title different file names', async () => {
    const app = new App();
    await backupToVault(app as any, '', '', [chat('a', 'Same'), chat('b', 'Same')], NOW);
    const names = app.vault.getFiles().map(f => f.name).sort();
    expect(names).toEqual(['2026-12-11 Same (2).md', '2026-12-11 Same.md']);
  });

  it('skips empty chats and empty memory', async () => {
    const app = new App();
    const r = await backupToVault(app as any, '', '  ', [{ ...chat('a', 'Empty'), messages: [] }], NOW);
    expect(r).toMatchObject({ chats: 0, memory: false });
    expect(app.vault.getFiles()).toHaveLength(0);
  });

  it('safeName removes characters that are not allowed in file names', () => {
    expect(safeName('a/b:c*d?')).toBe('a-b-c-d-');
    expect(safeName('   ')).toBe('Chat');
  });
});

describe('chat files no longer get a .bak copy', () => {
  const FOLDER = '.obsidian/plugins/engram-chat/chats';

  it('saving twice leaves exactly one file', async () => {
    const app = new App();
    const store = new ChatHistoryStore(app as any, FOLDER);
    await store.initialize();
    await store.save(chat('a', 'One'));
    await store.save(chat('a', 'Two'));
    const { files } = await app.vault.adapter.list(FOLDER);
    expect(files).toEqual([`${FOLDER}/a.json`]);
  });

  it('removes a .bak left by an older version the first time that chat is saved', async () => {
    const app = new App();
    const store = new ChatHistoryStore(app as any, FOLDER);
    await store.initialize();
    await app.vault.adapter.write(`${FOLDER}/a.json.bak`, '{}');
    await store.save(chat('a', 'One'));
    const { files } = await app.vault.adapter.list(FOLDER);
    expect(files).toEqual([`${FOLDER}/a.json`]);
  });
});
