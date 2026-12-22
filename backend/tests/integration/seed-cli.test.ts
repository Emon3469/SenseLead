/**
 * Executes the real seed CLI (`src/scripts/seed.ts`) as a child process.
 *
 * The other seed tests exercise the building blocks; this one exercises the
 * actual entry point — argument parsing, the config-derived demo users, the
 * knowledge-base load, the lead inserts and the process exit code. It runs
 * against a real MongoDB replica set so the CLI's own connection handling,
 * index creation and transaction handling are covered too.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { User } from '../../src/models/user.model.js';
import { Lead } from '../../src/models/lead.model.js';
import { KnowledgeDoc } from '../../src/models/knowledge-doc.model.js';

const execFileAsync = promisify(execFile);

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const seedEntry = path.join(projectRoot, 'src', 'scripts', 'seed.ts');

/** Minimum secrets the config validator accepts. */
const BASE_ENV = {
  NODE_ENV: 'test',
  JWT_ACCESS_SECRET: 'test-access-secret-value-at-least-32-chars',
  JWT_REFRESH_SECRET: 'test-refresh-secret-value-at-least-32-chars',
  LOG_LEVEL: 'silent',
  AI_PROVIDER: 'mock',
  ENRICHMENT_PROVIDER: 'mock',
} as const;

interface SeedRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function runSeed(uri: string, args: string[] = [], extraEnv: NodeJS.ProcessEnv = {}): Promise<SeedRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [path.join(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), seedEntry, ...args],
      {
        cwd: projectRoot,
        env: {
          ...process.env,
          ...BASE_ENV,
          MONGODB_URI: uri,
          SEED_ADMIN_EMAIL: 'seed.admin@example.com',
          SEED_ADMIN_PASSWORD: 'SeedAdminPass123!',
          SEED_AGENT_EMAIL: 'seed.agent@example.com',
          SEED_AGENT_PASSWORD: 'SeedAgentPass123!',
          ...extraEnv,
        },
        timeout: 120_000,
      },
    );
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: err.stdout ?? '', stderr: err.stderr ?? '', exitCode: err.code ?? 1 };
  }
}

describe('seed CLI (subprocess)', () => {
  let replSet: MongoMemoryReplSet;
  let uri: string;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    uri = replSet.getUri('leadforge-seed-cli-test');
  }, 120_000);

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await replSet.stop();
  });

  it('seeds users, leads and the knowledge base, then exits 0', async () => {
    const result = await runSeed(uri);

    expect(result.exitCode, `seed failed:\n${result.stderr}`).toBe(0);

    await mongoose.connect(uri);

    const admin = await User.findOne({ email: 'seed.admin@example.com' }).exec();
    const agent = await User.findOne({ email: 'seed.agent@example.com' }).exec();

    expect(admin).not.toBeNull();
    expect(admin!.role).toBe('Admin');
    expect(agent).not.toBeNull();
    expect(agent!.role).toBe('Agent');

    // The password is hashed, never stored in the clear. `passwordHash` is
    // `select: false`, so it must be requested explicitly.
    const withHash = await User.findOne({ email: 'seed.admin@example.com' })
      .select('+passwordHash')
      .exec();
    expect(withHash!.passwordHash).not.toBe('SeedAdminPass123!');
    expect(withHash!.passwordHash.startsWith('$2')).toBe(true);

    // And it is absent from a default projection.
    expect((admin as unknown as Record<string, unknown>).passwordHash).toBeUndefined();

    const leads = await Lead.find({ ownerId: admin!._id, isDeleted: false }).exec();
    expect(leads).toHaveLength(14);

    const knowledge = await KnowledgeDoc.countDocuments().exec();
    expect(knowledge).toBeGreaterThan(0);
  }, 120_000);

  it('is idempotent — a second run reuses the demo data', async () => {
    const result = await runSeed(uri);

    expect(result.exitCode, `seed failed:\n${result.stderr}`).toBe(0);

    const admin = await User.findOne({ email: 'seed.admin@example.com' }).exec();
    const leads = await Lead.find({ ownerId: admin!._id, isDeleted: false }).exec();

    // Users are reused, not duplicated, and no duplicate leads are created.
    expect(await User.countDocuments({ email: 'seed.admin@example.com' }).exec()).toBe(1);
    expect(leads).toHaveLength(14);
  }, 120_000);

  it('--reset wipes and recreates the demo leads', async () => {
    const result = await runSeed(uri, ['--reset']);

    expect(result.exitCode, `seed failed:\n${result.stderr}`).toBe(0);

    const admin = await User.findOne({ email: 'seed.admin@example.com' }).exec();
    const leads = await Lead.find({ ownerId: admin!._id, isDeleted: false }).exec();

    expect(leads).toHaveLength(14);
  }, 120_000);

  it('honours the SEED_ADMIN_* environment overrides', async () => {
    const result = await runSeed(uri, ['--reset'], {
      SEED_ADMIN_EMAIL: 'override.admin@example.com',
      SEED_AGENT_EMAIL: 'override.agent@example.com',
    });

    expect(result.exitCode, `seed failed:\n${result.stderr}`).toBe(0);

    expect(await User.findOne({ email: 'override.admin@example.com' }).exec()).not.toBeNull();
    expect(await User.findOne({ email: 'override.agent@example.com' }).exec()).not.toBeNull();
  }, 120_000);
});
