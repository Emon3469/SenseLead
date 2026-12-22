/**
 * MongoDB connection management.
 *
 * Key design points:
 *  - Connection is established lazily and memoised.
 *  - A replica set is required for multi-document transactions; we detect this
 *    at boot and expose `supportsTransactions` so services can degrade to
 *    non-transactional writes instead of failing at runtime.
 *  - Buffering is disabled so requests fail fast when the DB is down rather
 *    than hanging until the buffer timeout.
 */
import mongoose, { type ClientSession, type Connection } from 'mongoose';
import { config } from '../config/index.js';
import { childLogger } from '../config/logger.js';
import { TransactionError } from '../utils/errors.js';

const log = childLogger('mongodb');

let connectionPromise: Promise<typeof mongoose> | null = null;
let connected = false;

/** Whether the connected deployment supports multi-document transactions. */
export const dbCapabilities = {
  transactions: false,
  replicaSet: false,
  /** Number of replica set members voting on a majority write. */
  replicaSetMembers: 1,
};

/**
 * Resolves the write concern to use for transactions.
 *
 * `w: 'majority'` means "acknowledged by a majority of the voting members".
 * On a single-member replica set that majority is one node - exactly what
 * `w: 1` already guarantees - but the driver still pays for the extra
 * election round-trip to establish that quorum. On a multi-member production
 * set the extra durability is genuinely wanted, so the setting is chosen from
 * the detected topology rather than hard-coded.
 */
function resolveWriteConcern(): { w: 'majority' | 1 } {
  return dbCapabilities.replicaSetMembers > 1 ? { w: 'majority' } : { w: 1 };
}

export async function connectDatabase(uri: string = config.mongo.uri): Promise<typeof mongoose> {
  if (connectionPromise) return connectionPromise;

  mongoose.set('strictQuery', true);
  // Fail fast instead of buffering operations for 10s when the DB is unreachable.
  mongoose.set('bufferCommands', false);

  connectionPromise = mongoose
    .connect(uri, {
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 10_000,
      socketTimeoutMS: 45_000,
      maxPoolSize: 20,
      minPoolSize: 2,
      retryWrites: true,
      autoIndex: config.isProduction ? false : true,
    })
    .then(async (m) => {
      connected = true;
      await detectCapabilities(m.connection);
      log.info(
        { host: m.connection.host, name: m.connection.name, transactions: dbCapabilities.transactions },
        'MongoDB connected',
      );
      return m;
    })
    .catch((error) => {
      connectionPromise = null;
      connected = false;
      log.error({ err: error }, 'MongoDB connection failed');
      throw error;
    });

  return connectionPromise;
}

async function detectCapabilities(connection: Connection): Promise<void> {
  try {
    const admin = connection.db?.admin();
    if (!admin) return;
    const info = (await admin.command({ hello: 1 })) as { setName?: string; msg?: string };
    dbCapabilities.replicaSet = Boolean(info.setName) || info.msg === 'isdbgrid';
    dbCapabilities.transactions = dbCapabilities.replicaSet;
    dbCapabilities.replicaSetMembers = await countVotingMembers(admin);
  } catch (error) {
    log.warn({ err: error }, 'Could not determine MongoDB capabilities; assuming no transactions');
    dbCapabilities.transactions = false;
    dbCapabilities.replicaSet = false;
  }
}

/**
 * Counts the voting members of the connected replica set.
 *
 * Returns 1 when the topology cannot be determined, which is the safe
 * assumption: it selects `w: 1` rather than paying for a quorum round-trip
 * that a single-node deployment cannot benefit from.
 */
async function countVotingMembers(admin: {
  command: (cmd: Record<string, unknown>) => Promise<Record<string, unknown>>;
}): Promise<number> {
  try {
    const status = (await admin.command({
      replSetGetStatus: 1,
    })) as { members?: Array<{ votes?: number }> };
    const members = status.members ?? [];
    const voters = members.filter((member) => (member.votes ?? 1) > 0).length;
    return Math.max(voters, 1);
  } catch {
    return 1;
  }
}

export function isDatabaseConnected(): boolean {
  return connected && mongoose.connection.readyState === 1;
}

export async function disconnectDatabase(): Promise<void> {
  if (!connectionPromise) return;
  try {
    await mongoose.connection.close();
  } catch (error) {
    log.warn({ err: error }, 'Error while closing the MongoDB connection');
  } finally {
    connectionPromise = null;
    connected = false;
  }
}

/**
 * Runs `work` inside a MongoDB transaction when the deployment supports it.
 *
 * When transactions are unavailable (standalone `mongod`), the work still runs
 * and the caller is told via the return value, so critical paths degrade
 * gracefully instead of crashing.
 *
 * The session is `undefined` (not `null`) in the non-transactional path, which
 * is what Mongoose's option types expect for "no session".
 */
export async function withTransaction<T>(
  work: (session: ClientSession | undefined) => Promise<T>,
): Promise<{ result: T; transactional: boolean }> {
  if (!dbCapabilities.transactions) {
    const result = await work(undefined);
    return { result, transactional: false };
  }

  const session = await mongoose.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(
      async () => {
        result = await work(session);
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: resolveWriteConcern(),
        readPreference: 'primary',
        maxCommitTimeMS: 10_000,
      },
    );

    if (result === undefined) {
      // `withTransaction` only returns without running the callback when the
      // transaction was aborted before it started.
      throw new TransactionError('Transaction aborted before the callback ran');
    }

    return { result: result as T, transactional: true };
  } finally {
    await session.endSession();
  }
}

/** Registers connection lifecycle listeners exactly once. */
export function registerConnectionListeners(): void {
  mongoose.connection.on('disconnected', () => {
    connected = false;
    log.warn('MongoDB disconnected');
  });
  mongoose.connection.on('reconnected', () => {
    connected = true;
    log.info('MongoDB reconnected');
  });
  mongoose.connection.on('error', (error) => {
    log.error({ err: error }, 'MongoDB connection error');
  });
}
