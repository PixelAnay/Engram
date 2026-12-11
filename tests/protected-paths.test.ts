import { describe, it, expect } from 'vitest';
import { makeEnv, makeSettings, MEMORY_PATH } from './helpers';
import { isProtectedPath } from '../src/utils/pathUtils';

const FILES = {
  'Note.md': 'plain note',
};

describe('isProtectedPath', () => {
  const s = makeSettings();
  it('protects only the vault root', () => {
    expect(isProtectedPath('', s)).toBe(true);
    expect(isProtectedPath('/', s)).toBe(true);
    for (const p of ['Note.md', 'Intelligence', 'Intelligence/Memory.md']) expect(isProtectedPath(p, s)).toBe(false);
  });
  it('read mode never protects', () => {
    expect(isProtectedPath('', s, 'read')).toBe(false);
  });
});

describe('the memory file is out of the AI note tools\' reach', () => {
  it('read_note cannot open it, and write tools cannot touch it', async () => {
    const memory = '# Stored Memories\n\n- [2025-01-01|m1] keep me\n';
    const env = await makeEnv({ settings: { editPermission: 'full_edit' }, memory, files: FILES });

    const calls: Array<[string, Record<string, unknown>]> = [
      ['read_note', { path: MEMORY_PATH }],
      ['append_to_note', { path: MEMORY_PATH, content: 'x' }],
      ['edit_note', { path: MEMORY_PATH, mode: 'full_overwrite', new_content: 'gone' }],
      ['create_note', { path: MEMORY_PATH, content: 'x', overwrite: true }],
      ['delete_note', { path: MEMORY_PATH, confirm: true }],
      ['move_note', { source: MEMORY_PATH, destination: 'Elsewhere/x.md' }],
    ];
    for (const [tool, args] of calls) {
      expect(await env.tools.execute(tool, JSON.stringify(args))).toMatch(/^Error/);
    }
    expect(await env.readMemory()).toBe(memory);
  });

  it('the memory file never appears in vault search results', async () => {
    const env = await makeEnv({ memory: '# Stored Memories\n\n- [2025-01-01|m1] secret fact\n', files: FILES });
    const out = await env.tools.execute('search_vault', JSON.stringify({ query: 'secret' }));
    expect(out).not.toContain('Memory.md');
  });
});

describe('rename_note new_name validation', () => {
  it.each(['../x.md', 'sub/x.md', 'a\\b.md', '..', '.'])('rejects %s', async (name) => {
    const env = await makeEnv({ settings: { editPermission: 'full_edit' }, files: FILES });
    const out = await env.tools.execute('rename_note', JSON.stringify({ path: 'Note.md', new_name: name }));
    expect(out).toMatch(/^Error/);
    expect(env.app.vault.getAbstractFileByPath('Note.md')).not.toBeNull();
  });

  it('renames within the folder and keeps the .md extension', async () => {
    const env = await makeEnv({ settings: { editPermission: 'full_edit' }, files: FILES });
    const out = await env.tools.execute('rename_note', JSON.stringify({ path: 'Note.md', new_name: 'Renamed' }));
    expect(out).not.toMatch(/^Error/);
    expect(env.app.vault.getAbstractFileByPath('Renamed.md')).not.toBeNull();
  });
});

describe('permission levels', () => {
  it('read_append allows append only', async () => {
    const env = await makeEnv({ settings: { editPermission: 'read_append' }, files: FILES });
    expect(await env.tools.execute('append_to_note', JSON.stringify({ path: 'Note.md', content: 'more' })))
      .not.toMatch(/^Error/);
    const edit = await env.tools.execute('edit_note', JSON.stringify({
      path: 'Note.md', mode: 'replace_block', old_text: 'plain', new_text: 'changed',
    }));
    expect(edit).toMatch(/^Error.*full_edit/);
    expect(await env.read('Note.md')).toBe('plain note\n\nmore');
    expect(await env.tools.execute('create_folder', JSON.stringify({ path: 'NewFolder' }))).toMatch(/^Error/);
    expect(env.app.vault.getAbstractFileByPath('NewFolder')).toBeNull();
  });

  it('full_edit allows editing normal notes', async () => {
    const env = await makeEnv({ settings: { editPermission: 'full_edit' }, files: FILES });
    const out = await env.tools.execute('edit_note', JSON.stringify({
      path: 'Note.md', mode: 'replace_block', old_text: 'plain', new_text: 'changed',
    }));
    expect(out).not.toMatch(/^Error/);
    expect(await env.read('Note.md')).toBe('changed note');
  });
});
