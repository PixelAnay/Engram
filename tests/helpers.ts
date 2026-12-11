import { App, TFile } from 'obsidian';
import { PluginDataStore } from '../src/storage/PluginDataStore';
import { MemoryManager } from '../src/memory/MemoryManager';
import { ToolExecutor } from '../src/tools';
import { DEFAULT_SETTINGS } from '../src/settings';
import type { EngramSettings } from '../src/types';

/** Where the memory file lives: in the plugin folder, next to the chats folder. */
export const MEMORY_PATH = '.obsidian/plugins/engram-chat/Memory.md';

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function makeSettings(over: Partial<EngramSettings> = {}): EngramSettings {
  return { ...clone(DEFAULT_SETTINGS), ...over } as EngramSettings;
}

export function makeStore(initial: any = {}) {
  let disk: any = clone(initial);
  const store = new PluginDataStore({
    async loadData() { return disk; },
    async saveData(d: any) { disk = clone(d); },
  });
  return { store, getDisk: () => disk };
}

/** Minimal indexer stub: the tools only need these calls for write operations. */
export function makeIndexerStub() {
  return {
    updateFile: async () => {},
    removeFile: () => {},
    renameFile: async () => {},
    readNote: async () => null,
    search: () => [],
    listFolder: () => [],
    getNoteMeta: () => null,
    fullTextSearch: async () => [],
  } as any;
}

export async function makeEnv(opts: {
  settings?: Partial<EngramSettings>;
  files?: Record<string, string>;
  /** Content of the memory file (it lives outside the vault index). */
  memory?: string;
  folders?: string[];
  ready?: boolean;
} = {}) {
  const app = new App();
  const settings = makeSettings(opts.settings);
  const { store } = makeStore();
  await store.load();

  for (const f of opts.folders ?? []) {
    if (!app.vault.getAbstractFileByPath(f)) await app.vault.createFolder(f);
  }
  for (const [path, content] of Object.entries(opts.files ?? {})) {
    const parts = path.split('/');
    parts.pop();
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!app.vault.getAbstractFileByPath(cur)) await app.vault.createFolder(cur);
    }
    await app.vault.create(path, content);
  }

  if (opts.memory !== undefined) await app.vault.adapter.write(MEMORY_PATH, opts.memory);
  const mm = new MemoryManager(app as any, MEMORY_PATH);
  if (opts.ready !== false) mm.markReady();
  const tools = new ToolExecutor(app as any, makeIndexerStub(), settings);
  tools.setMemoryManager(mm);
  const read = async (p: string) => {
    const f = app.vault.getAbstractFileByPath(p);
    return f instanceof TFile ? app.vault.read(f) : null;
  };
  const readMemory = async () => (await app.vault.adapter.exists(MEMORY_PATH) ? app.vault.adapter.read(MEMORY_PATH) : null);
  return { app, settings, store, mm, tools, read, readMemory };
}
