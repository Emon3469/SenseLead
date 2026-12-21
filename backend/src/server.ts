/**
 * Server entry point.
 *
 * Boot order matters: configuration is validated at import time, the database
 * is connected before the port is opened (so the API never accepts traffic it
 * cannot serve), and the knowledge base is seeded before serving.
 */
import { config } from './config/index.js';
import { logger } from './config/logger.js';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase, registerConnectionListeners } from './infra/database.js';
import { closeCacheStore } from './infra/cache.js';
import { seedKnowledgeBase } from './services/knowledge/knowledge.service.js';

async function bootstrap(): Promise<void> {
  registerConnectionListeners();

  await connectDatabase();
  await seedKnowledgeBase();

  const app = await createApp();

  const server = app.listen(config.port, config.host, () => {
    logger.info(
      {
        port: config.port,
        host: config.host,
        env: config.env,
        aiProvider: config.ai.provider,
        enrichmentProvider: config.enrichment.provider,
      },
      'LeadForge API listening',
    );
  });

  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down');
    server.close(async () => {
      await disconnectDatabase();
      await closeCacheStore();
      logger.info('Shutdown complete');
      process.exit(0);
    });
    // Force-exit if connections keep the server open past the grace period.
    setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'Uncaught exception; shutting down');
    void shutdown('uncaughtException');
  });
}

bootstrap().catch((error) => {
  logger.fatal({ err: error }, 'Failed to start the server');
  process.exit(1);
});
