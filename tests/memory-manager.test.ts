import { describe, it, expect, beforeEach } from 'vitest';
import { App, Notice } from 'obsidian';
import { MemoryManager } from '../src/memory/MemoryManager';
import { parseEntries } from '../src/memory/memoryFormat';

const PATH = '.obsidian/plugins/engram-chat/Memory.md';
const HEAD = '# Stored Memories\n\n';
const INTRO = 'My own paragraph that must never change.\n\n';

async function setup(opts: { file?: string | null; ready?: boolean } = {}) {
  const app = new App();
  if (opts.file !== null && opts.file !== undefined) await app.vault.adapter.write(PATH, opts.file);
  const mm = new MemoryManager(app as any, PATH);
  if (opts.ready !== false) mm.markReady();
  const read = async () => app.vault.adapter.read(PATH);
  return { app, mm, read };
}

beforeEach(() => Notice.reset());

describe('MemoryManager: preserving the file', () => {
  it('add / update / remove never change non-entry text', async () => {
    const seed = `---\ntags: [me]\n---\n\n${INTRO}${HEAD}`;
    const { mm, read } = await setup({ file: seed });

    for (const f of ['one', 'two', 'three', 'four', 'five']) {
      expect((await mm.add([f])).status).toBe('saved');
    }
    let entries = parseEntries(await read());
    expect(entries).toHaveLength(5);

    expect((await mm.remove(entries[1].id)).ok).toBe(true);
    entries = parseEntries(await read());
    expect((await mm.update(entries[0].id, 'ONE updated')).ok).toBe(true);

    const text = await read();
    expect(text.startsWith(`---\ntags: [me]\n---\n\n${INTRO}${HEAD}`)).toBe(true);
    expect(parseEntries(text).map(e => e.fact)).toEqual(['ONE updated', 'three', 'four', 'five']);
  });

  it('forget returns true only when something was removed', async () => {
    const { mm } = await setup({ file: `${HEAD}- [2025-01-01|m1] a\n` });
    expect(await mm.forget('nope')).toBe(false);
    expect(await mm.forget('m1')).toBe(true);
  });

  it('can delete the last remaining entry and keeps the rest', async () => {
    const { mm, read } = await setup({ file: `${INTRO}${HEAD}- [2025-01-01|m1] a\n` });
    expect(await mm.forget('m1')).toBe(true);
    expect(await read()).toBe(`${INTRO}${HEAD}`);
  });

  it('clearAll removes entries but keeps free text', async () => {
    const { mm, read } = await setup({ file: `${INTRO}${HEAD}- [2025-01-01|m1] a\n- [2025-01-02|m2] b\n` });
    expect((await mm.clearAll()).ok).toBe(true);
    const text = await read();
    expect(parseEntries(text)).toHaveLength(0);
    expect(text).toContain('My own paragraph that must never change.');
  });

  it('update on an unknown id reports not_found and leaves the file identical', async () => {
    const seed = `${HEAD}- [2025-01-01|m1] a\n`;
    const { mm, read } = await setup({ file: seed });
    expect(await mm.update('missing', 'x')).toMatchObject({ ok: false, reason: 'not_found' });
    expect(await read()).toBe(seed);
  });

  it('keeps a user edit made while the operation was waiting in the queue', async () => {
    const { mm, app, read } = await setup({ file: `${HEAD}- [2025-01-01|m1] a\n` });
    const pending = mm.add(['new fact']);
    await app.vault.adapter.write(PATH, `${HEAD}USER NOTE\n\n- [2025-01-01|m1] a\n`);
    await pending;
    const text = await read();
    expect(text).toContain('USER NOTE');
    expect(text).toContain('new fact');
  });

  it('serializes concurrent adds without losing any', async () => {
    const { mm, read } = await setup({ file: HEAD });
    await Promise.all(Array.from({ length: 12 }, (_, i) => mm.add([`fact ${i}`])));
    expect(parseEntries(await read())).toHaveLength(12);
  });

  it('rejects an empty update and leaves the file identical', async () => {
    const seed = `${HEAD}- [2025-01-01|m1] a\n`;
    const { mm, read } = await setup({ file: seed });
    expect(await mm.update('m1', '   ')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await read()).toBe(seed);
  });
});

describe('MemoryManager: file in the plugin folder', () => {
  it('creates the file from the template on the first fact', async () => {
    const { mm, app, read } = await setup({ file: null });
    expect(await app.vault.adapter.exists(PATH)).toBe(false);
    expect((await mm.add(['first ever fact'])).status).toBe('saved');
    expect(await read()).toContain('# Stored Memories');
    expect(parseEntries(await read())).toHaveLength(1);
  });

  it('the file is invisible to the vault (no note, not in the file explorer)', async () => {
    const { mm, app } = await setup({ file: null });
    await mm.add(['hidden fact']);
    expect(app.vault.getAbstractFileByPath(PATH)).toBeNull();
    expect(app.vault.getAbstractFileByPath('Intelligence/Memory.md')).toBeNull();
  });

  it('reading a missing file gives an empty memory', async () => {
    const { mm } = await setup({ file: null });
    expect(await mm.load()).toBe('');
    expect((await mm.parse()).entries).toEqual([]);
  });

  it('update / remove / clear on a missing file do nothing and create nothing', async () => {
    const { mm, app } = await setup({ file: null });
    expect(await mm.update('x', 'y')).toMatchObject({ ok: false, reason: 'not_found' });
    expect(await mm.remove('x')).toMatchObject({ ok: false, reason: 'not_found' });
    expect((await mm.clearAll()).ok).toBe(true);
    expect(await app.vault.adapter.exists(PATH)).toBe(false);
  });

  it('saveRaw writes exactly what the user typed, and the editor starts from the template when empty', async () => {
    const { mm, read } = await setup({ file: null });
    expect(await mm.loadForEditing()).toContain('# Stored Memories');
    expect((await mm.saveRaw('my own text\n- [2025-01-01|u1] typed by hand\n')).ok).toBe(true);
    expect(await read()).toBe('my own text\n- [2025-01-01|u1] typed by hand\n');
  });

  it('holds writes until the layout is ready', async () => {
    const { mm, read } = await setup({ file: HEAD, ready: false });
    let done = false;
    const p = mm.add(['early']).then(r => { done = true; return r; });
    await new Promise(r => setTimeout(r, 20));
    expect(done).toBe(false);
    expect(parseEntries(await read())).toHaveLength(0);
    mm.markReady();
    expect((await p).status).toBe('saved');
  });
});
