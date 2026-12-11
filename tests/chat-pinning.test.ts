import { describe, it, expect } from 'vitest';
import { App } from 'obsidian';
import { ChatHistoryStore } from '../src/chat/ChatHistoryStore';
import { ChatSessionService } from '../src/chat/ChatSessionService';
import { SessionManager } from '../src/chat/SessionManager';
import type { ChatSession, ChatMessage } from '../src/types';

const FOLDER = '.obsidian/plugins/engram-chat/chats';

const turns = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => [
    { role: 'user' as const, content: `question ${i}` },
    { role: 'assistant' as const, content: `answer ${i}` },
  ]).flat();

const session = (over: Partial<ChatSession>): ChatSession => ({
  id: 's', title: 'question 0', createdAt: 1, updatedAt: 2, messages: turns(2), ...over,
});

async function setup() {
  const app = new App();
  const store = new ChatHistoryStore(app as any, FOLDER);
  await store.initialize();
  const service = new ChatSessionService(store, { onChanged: () => {} });
  const plugin: any = {
    app,
    get chatSessions() { return service.sessions; },
    upsertChatSession: (s: ChatSession) => service.upsert(s),
    deleteChatSession: (id: string) => service.remove(id),
    flushChat: (id: string) => service.flush(id),
    flushAllChats: () => service.flushAll(),
  };
  return { store, service, sm: new SessionManager(plugin) };
}

describe('pinning and renaming chats', () => {
  it('a pinned chat is saved to disk and loaded back as pinned', async () => {
    const env = await setup();
    env.service.upsert(session({ id: 'a', pinned: true }));
    await env.service.flushAll();
    const [loaded] = await env.store.loadAll();
    expect(loaded.pinned).toBe(true);
  });

  it('pin and a new title survive saving new messages to the chat', async () => {
    const env = await setup();
    env.service.sessions = [session({ id: 'a' })];
    env.sm.switchTo('a');
    env.sm.setPinned('a', true);
    env.sm.rename('a', 'Trip planning');
    env.sm.save(turns(3));
    const s = env.service.sessions.find(x => x.id === 'a')!;
    expect(s.pinned).toBe(true);
    expect(s.title).toBe('Trip planning');
    expect(s.messages).toHaveLength(6);
  });
});
