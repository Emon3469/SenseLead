/**
 * Structured application logger (pino).
 *
 * A dedicated child logger is created per module so log lines carry a `module`
 * field, making production logs greppable without a log parser.
 */
import pino, { type Logger } from 'pino';
import { config } from '../config/index.js';

const redactPaths = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'password',
  '*.password',
  'passwordHash',
  '*.passwordHash',
  'apiKey',
  '*.apiKey',
  'token',
  '*.token',
  'refreshToken',
  '*.refreshToken',
  'accessToken',
  '*.accessToken',
];

const baseLogger: Logger = pino({
  level: config.isTest ? 'silent' : config.logLevel,
  redact: { paths: redactPaths, censor: '[REDACTED]' },
  base: { service: 'leadforge-api', env: config.env },
  timestamp: pino.stdTimeFunctions.isoTime,
  transport: config.isProduction
    ? undefined
    : {
        target: 'pino/file',
        options: { destination: 1 },
      },
});

export const logger = baseLogger;

/** Creates a namespaced child logger, e.g. `childLogger('auth')`. */
export function childLogger(module: string): Logger {
  return baseLogger.child({ module });
}
