/**
 * Boots a real HTTP server for manual verification.
 *
 * Starts an in-memory MongoDB replica set (transactions work), connects the app
 * to it, and listens on the configured port so the API can be exercised with
 * curl exactly as a client would.
 *
 * Usage: npx tsx scripts/dev-server.ts
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { seedKnowledgeBase } from '../src/services/knowledge/knowledge.service.js';

async function main(): Promise<void> {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replSet.getUri('leadforge');

  await mongoose.connect(uri);
  // eslint-disable-next-line no-console
  console.log(`[dev-server] MongoDB replica set ready at ${uri}`);

  const docs = await seedKnowledgeBase();
  // eslint-disable-next-line no-console
  console.log(`[dev-server] Knowledge base seeded (${docs} documents)`);

  const app = await createApp();
  const port = Number(process.env.DEV_SERVER_PORT ?? 4000);

  const server = app.listen(port, '127.0.0.1', () => {
    // eslint-disable-next-line no-console
    console.log(`[dev-server] LeadForge API listening on http://127.0.0.1:${port}`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await mongoose.disconnect();
    await replSet.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('[dev-server] failed to start', error);
  process.exit(1);
});
