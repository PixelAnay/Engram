import { describe, it, expect, vi } from 'vitest';
import { App } from 'obsidian';
import { ChatHistoryStore } from '../src/chat/ChatHistoryStore';
import { ChatSessionService } from '../src/chat/ChatSessionService';
import { SessionManager } from '../src/chat/SessionManager';
import type { ChatSession } from '../src/types';

const FOLDER = '.obsidian/plugins/engram-chat/chats';

const mk = (id: string, n = 1, updatedAt = 1000): ChatSession => ({
  id, title: `Chat ${id}`, createdAt: 1, updatedAt,
  messages: Array.from({ length: n }, (_, i) => ({ role: 'user' as const, content: `m${i}` })),
});

async function setup() {
  const app = new App();
  const store = new ChatHistoryStore(app as any, FOLDER);
  await store.initialize();

  let changed = 0;
  const service = new ChatSessionService(store, {
    onChanged: () => { changed++; },
  });

  const plugin: any = {
    app,
    get chatSessions() { return service.sessions; },
    upsertChatSession: (s: ChatSession) => service.upsert(s),
    deleteChatSession: (id: string) => service.remove(id),
    flushChat: (id: string) => service.flush(id),
    flushAllChats: () => service.flushAll(),
  };
  const sm = new SessionManager(plugin);

  const exists = (id: string) => store.exists(id);
  const readJson = async (id: string) =>
    JSON.parse(await app.vault.adapter.read(`${FOLDER}/${id}.json`));

  return {
    app, store, service, sm, settle: () => new Promise(r => setTimeout(r, 15)),
    exists, readJson,
    get changed() { return changed; },
  };
}

describe('/clear keeps the chat', () => {
  it('an emptied session stays in the list and stays active, even though its file is deleted', async () => {
    const env = await setup();
    env.service.sessions = [];
    const s = env.sm.createAndActivate();
    env.service.upsert({ ...s, messages: mk('x', 2).messages });
    await env.service.flushAll();
    await env.settle();
    expect(await env.exists(s.id)).toBe(true);

    env.sm.clearCurrentMessages();
    await env.settle();

    expect(await env.exists(s.id)).toBe(false);                    // no file for an empty chat
    expect(env.service.sessions.map(x => x.id)).toContain(s.id);    // but still in memory / UI
    expect(env.sm.currentId).toBe(s.id);
    expect(env.sm.currentSession?.messages).toEqual([]);
    expect(env.sm.currentSession?.title).toBe('New chat');
  });
});

describe('saving', () => {
  it('writes after the debounce delay', async () => {
    vi.useFakeTimers();
    try {
      const env = await setup();
      env.service.upsert(mk('a'));
      expect(await env.exists('a')).toBe(false);
      await vi.advanceTimersByTimeAsync(900);
      expect(await env.exists('a')).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('flushAll (unload / quit / view close) writes pending changes immediately', async () => {
    const env = await setup();
    env.service.upsert(mk('a', 3));
    expect(await env.exists('a')).toBe(false);
    expect(env.service.hasPending('a')).toBe(true);
    await env.service.flushAll();
    expect(await env.exists('a')).toBe(true);
    expect((await env.readJson('a')).messages).toHaveLength(3);
    expect(env.service.hasPending()).toBe(false);
  });

  it('switching chats flushes the chat being left', async () => {
    const env = await setup();
    const a = env.sm.createAndActivate();
    env.service.upsert({ ...a, messages: mk('a', 2).messages });
    const b = mk('b');
    env.service.upsert(b);
    expect(await env.exists(a.id)).toBe(false);
    env.sm.switchTo('b');
    await env.settle();
    expect(await env.exists(a.id)).toBe(true);
  });
});

describe('loadAll', () => {
  it('loads every session previously saved to the store', async () => {
    const env = await setup();
    env.service.upsert(mk('a', 1, 2000));
    env.service.upsert(mk('b', 2, 3000));
    await env.service.flushAll();

    const fresh = new ChatSessionService(env.store, { onChanged: () => {} });
    const count = await fresh.loadAll();
    expect(count).toBe(2);
    expect(fresh.sessions.map(s => s.id).sort()).toEqual(['a', 'b']);
  });
});

describe('deleting chats', () => {
  it('deleting a NON-active chat keeps the current one', async () => {
    const env = await setup();
    env.service.sessions = [mk('a', 1, 3000), mk('b', 1, 2000)];
    env.sm.switchTo('a');
    expect(env.sm.delete('b')).toBeNull();
    expect(env.sm.currentId).toBe('a');
    expect(env.service.sessions.map(s => s.id)).toEqual(['a']);
  });

  it('deleting the active chat returns the next one to show', async () => {
    const env = await setup();
    env.service.sessions = [mk('a', 1, 3000), mk('b', 1, 2000)];
    env.sm.switchTo('a');
    const next = env.sm.delete('a');
    expect(next?.id).toBe('b');
    expect(env.sm.currentId).toBe('b');
  });

  it('deleting the only chat creates a fresh one', async () => {
    const env = await setup();
    env.service.sessions = [mk('a')];
    env.sm.switchTo('a');
    const next = env.sm.delete('a');
    expect(next).not.toBeNull();
    expect(next!.id).not.toBe('a');
    expect(next!.messages).toEqual([]);
  });
});
