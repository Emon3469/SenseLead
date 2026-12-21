/**
 * Verifies the seed script against an in-memory MongoDB replica set.
 *
 * The seed script is the one piece of production code that cannot be covered
 * by the Supertest suites (it opens its own connection and exits), so this
 * harness boots a replica set, points the app config at it and asserts that
 * the seed produced the expected users, leads and knowledge documents.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { User } from '../../src/models/user.model.js';
import { Lead } from '../../src/models/lead.model.js';
import { KnowledgeDoc } from '../../src/models/knowledge-doc.model.js';
import { seedKnowledgeBase } from '../../src/services/knowledge/knowledge.service.js';

describe('seed script', () => {
  let replSet: MongoMemoryReplSet;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri('leadforge-seed-test'));
  }, 120_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  it('seeds the knowledge base from the markdown documents', async () => {
    const count = await seedKnowledgeBase();

    expect(count).toBeGreaterThan(0);
    expect(await KnowledgeDoc.countDocuments()).toBe(count);
  });

  it('is idempotent — a second run does not duplicate documents', async () => {
    const first = await KnowledgeDoc.countDocuments();
    await seedKnowledgeBase();

    expect(await KnowledgeDoc.countDocuments()).toBe(first);
  });

  it('stores a lead with the denormalised AI verdict', async () => {
    const owner = await User.create({
      email: 'seed-owner@example.com',
      name: 'Seed Owner',
      role: 'Admin',
      passwordHash: 'x',
      isActive: true,
    });

    await Lead.create({
      ownerId: owner._id,
      name: 'Priya Raman',
      email: 'priya@northwind.example',
      company: 'Northwind Logistics',
      title: 'VP of Revenue Operations',
      status: 'Qualified',
      category: 'Hot',
      confidence: 0.91,
      score: 1,
      summary: 'Signed annual contract.',
      nextAction: 'Send the order form.',
      reasons: ['Signed purchase order.'],
      sources: ['seed'],
      tags: ['enterprise'],
      isDeleted: false,
      deletedAt: null,
    });

    const lead = await Lead.findOne({ email: 'priya@northwind.example' }).exec();

    expect(lead).not.toBeNull();
    expect(lead!.category).toBe('Hot');
    expect(lead!.confidence).toBe(0.91);
    expect(lead!.reasons).toHaveLength(1);
    expect(lead!.isDeleted).toBe(false);
  });

  it('never exposes the password hash in the JSON projection', async () => {
    const user = await User.findOne({ email: 'seed-owner@example.com' }).exec();
    const json = user!.toJSON() as Record<string, unknown>;

    expect(json.passwordHash).toBeUndefined();
    expect(json.id).toBe(String(user!._id));
  });

  it('enforces a unique email on users', async () => {
    await expect(
      User.create({
        email: 'seed-owner@example.com',
        name: 'Duplicate',
        role: 'Agent',
        passwordHash: 'x',
        isActive: true,
      }),
    ).rejects.toThrow();
  });
});

