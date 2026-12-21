/**
 * Shared test helpers.
 *
 * Provides an in-memory MongoDB (via `mongodb-memory-server`) so the test
 * suite is fully hermetic: no external database, no network, no API keys.
 * HTTP requests go through `supertest`, which binds the Express app to an
 * ephemeral port for the duration of each request.
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { createRequire } from 'node:module';
import type supertest from 'supertest';
import { createApp, type AppOverrides } from '../src/app.js';
import { MockLlmProvider } from '../src/services/ai/llm/mock-llm.provider.js';
import { StaticRetriever, type RetrievedChunk } from '../src/services/ai/rag/retriever.js';
import { EnrichmentService } from '../src/services/enrichment/enrichment.service.js';
import { MockEnrichmentProvider } from '../src/services/enrichment/providers/mock.provider.js';
import type { LlmProvider } from '../src/services/ai/llm/llm-provider.js';
import type { Express } from 'express';

let replSet: MongoMemoryReplSet | null = null;

/**
 * `supertest` ships as CommonJS. Under Vite's ESM transform the default
 * import can be elided, so bind it through `createRequire` to get the real
 * callable export in every module context.
 */
const require = createRequire(import.meta.url);
const request = require('supertest') as typeof supertest;

/**
 * Boots an in-memory MongoDB replica set.
 *
 * A replica set (not a standalone) is required so that multi-document
 * transactions — a core part of the AI pipeline — are exercised for real.
 */
export async function startDatabase(): Promise<void> {
  if (replSet) return;
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const uri = replSet.getUri();
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { dbName: 'leadforge-test' });
}

export async function stopDatabase(): Promise<void> {
  await mongoose.connection.dropDatabase().catch(() => undefined);
  await mongoose.connection.close().catch(() => undefined);
  if (replSet) {
    await replSet.stop();
    replSet = null;
  }
}

/** Clears every collection between tests. */
export async function clearDatabase(): Promise<void> {
  const collections = mongoose.connection.collections;
  for (const key of Object.keys(collections)) {
    await collections[key]!.deleteMany({});
  }
}

export interface TestContext {
  app: Express;
  llm: LlmProvider;
  chunks: RetrievedChunk[];
}

/**
 * Builds an Express app wired with deterministic fakes.
 * Tests can override the LLM provider to simulate failures.
 */
export async function buildTestApp(overrides: AppOverrides = {}): Promise<TestContext> {
  const llm = overrides.llmProvider ?? new MockLlmProvider();
  const chunks: RetrievedChunk[] = [
    {
      id: 'icp#0',
      text: 'A lead is Hot when there is explicit budget, a timeline and a decision maker.',
      title: 'Ideal Customer Profile',
      source: 'knowledge_base/icp',
      category: 'icp',
      score: 1.2,
      matchedTerms: ['budget', 'timeline'],
    },
  ];

  const app = await createApp({
    ...overrides,
    llmProvider: llm,
    retriever: overrides.retriever ?? new StaticRetriever(chunks),
    enrichmentService:
      overrides.enrichmentService ??
      new EnrichmentService(new MockEnrichmentProvider({ failRate: 0 })),
  });

  return { app, llm, chunks };
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  user: { id: string; email: string; name: string; role: string };
}

let userCounter = 0;

/** Registers a user and returns their tokens. */
export async function registerUser(
  app: Express,
  overrides: { email?: string; password?: string; name?: string } = {},
): Promise<AuthResponse> {
  userCounter += 1;
  const response = await request(app)
    .post('/api/auth/register')
    .send({
      email: overrides.email ?? `user-${userCounter}-${Date.now()}@example.com`,
      password: overrides.password ?? 'SuperSecret123',
      name: overrides.name ?? 'Test User',
    });

  if (response.status !== 201) {
    throw new Error(`Failed to register test user: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.data as AuthResponse;
}

/** Promotes a user to the Admin role (test-only helper). */
export async function promoteToAdmin(userId: string): Promise<void> {
  const { User } = await import('../src/models/user.model.js');
  await User.updateOne({ _id: userId }, { $set: { role: 'Admin' } }).exec();
}

/** Makes an authenticated request against the app under test. */
export function authRequest(
  app: Express,
  token: string,
  method: 'get' | 'post' | 'patch' | 'put' | 'delete',
  path: string,
  body?: unknown,
) {
  return withBody(request(app), method, path, body, { Authorization: `Bearer ${token}` });
}

/** Makes an unauthenticated request against the app under test. */
export function plainRequest(
  app: Express,
  method: 'get' | 'post' | 'patch' | 'put' | 'delete',
  path: string,
  body?: unknown,
) {
  return withBody(request(app), method, path, body);
}

/**
 * Dispatches the request.
 *
 * `supertest`'s top-level `request(app)` only exposes HTTP verbs; header
 * helpers such as `.set()` live on the `Test` object that each verb returns.
 * So the verb is selected first, then headers are applied to that test.
 */
function withBody(
  agent: ReturnType<typeof request>,
  method: 'get' | 'post' | 'patch' | 'put' | 'delete',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const payload = body === undefined ? undefined : (body as object);
  const verb = method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete';

  let test: ReturnType<typeof agent.get>;
  switch (verb) {
    case 'get':
      test = agent.get(path);
      break;
    case 'post':
      test = agent.post(path);
      break;
    case 'patch':
      test = agent.patch(path);
      break;
    case 'put':
      test = agent.put(path);
      break;
    case 'delete':
      test = agent.delete(path);
      break;
    default:
      throw new Error(`Unsupported HTTP method: ${method}`);
  }

  if (headers) {
    for (const [name, value] of Object.entries(headers)) {
      test = test.set(name, value);
    }
  }

  if (payload === undefined) {
    return test;
  }
  if (verb === 'get') {
    return test.query(payload as never);
  }
  return test.send(payload);
}
