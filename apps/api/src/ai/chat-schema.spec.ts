import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(__dirname, '../../prisma/migrations/20261110090000_ai_chat_core/migration.sql'), 'utf8');
const schema = readFileSync(resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');

describe('AI-25 chat data contract', () => {
  it('keeps human-message accounting distinct from model-generated tool results', () => {
    expect(schema).toMatch(/model AiChatMessage \{[\s\S]*?model\s+String\s+@default\(""\)/);
    expect(migration).toContain('"model" TEXT NOT NULL DEFAULT \'\'');
    expect(migration).toContain('CHECK ("role" IN (\'user\', \'assistant\'))');
    expect(migration).toContain('"truncated" BOOLEAN NOT NULL DEFAULT false');
  });

  it('cascades message retention and user deletion and supports ordered history', () => {
    expect(migration).toContain('REFERENCES "users"("id") ON DELETE CASCADE');
    expect(migration).toContain('REFERENCES "ai_conversations"("id") ON DELETE CASCADE');
    expect(migration).toContain('ON "ai_conversations"("user_id", "updated_at")');
    expect(migration).toContain('ON "ai_chat_messages"("conversation_id", "created_at")');
    expect(schema).toMatch(/aiConversations\s+AiConversation\[\]/);
  });

  it('initializes only the named customer plans with the approved chat grants', () => {
    const updates = migration.match(/UPDATE "plan_definitions"[\s\S]*?;/g)!;
    expect(updates).toHaveLength(2);
    expect(updates[0]).toContain('"chat_monthly_credits" = 300, "chat_daily_messages" = 30');
    expect(updates[0]).toContain("'user_free' AND \"audience\" = 'END_USER'");
    expect(updates[1]).toContain("ARRAY['fast', 'balanced', 'strong']");
    expect(updates[1]).toContain('"chat_monthly_credits" = 3000, "chat_daily_messages" = 200');
    expect(updates[1]).toContain("('user_premium_monthly', 'user_premium_annual') AND \"audience\" = 'END_USER'");
  });

  it('R-091: one request key per user, removed with the user or the conversation', () => {
    const keys = readFileSync(resolve(__dirname, '../../prisma/migrations/20261226120000_chat_request_key/migration.sql'), 'utf8');
    expect(keys).toContain('ON "ai_chat_requests"("user_id", "request_key")');
    expect(keys).toContain('ON "ai_chat_requests"("conversation_id")');
    expect(keys).toContain('REFERENCES "users"("id") ON DELETE CASCADE');
    expect(keys).toContain('REFERENCES "ai_conversations"("id") ON DELETE CASCADE');
    expect(schema).toMatch(/model AiChatRequest \{[\s\S]*?@@unique\(\[userId, requestKey\]\)/);
  });
});
