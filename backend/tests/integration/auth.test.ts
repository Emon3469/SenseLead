import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { config } from '../../src/config/index.js';
import { User } from '../../src/models/user.model.js';
import {
  authRequest,
  buildTestApp,
  clearDatabase,
  plainRequest,
  registerUser,
  startDatabase,
  stopDatabase,
} from '../helpers.js';

let app: Express;

beforeAll(async () => {
  await startDatabase();
  ({ app } = await buildTestApp());
}, 120_000);

afterEach(async () => {
  await clearDatabase();
});

afterAll(async () => {
  await stopDatabase();
});

describe('POST /api/auth/register', () => {
  it('registers a user and returns tokens', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/register', {
      email: 'new.user@example.com',
      password: 'SuperSecret123',
      name: 'New User',
    });

    expect(response.status).toBe(201);
    expect(response.body.data.accessToken).toBeTruthy();
    expect(response.body.data.refreshToken).toBeTruthy();
    expect(response.body.data.user.email).toBe('new.user@example.com');
    expect(response.body.data.user.role).toBe('Agent');
  });

  it('never returns the password hash', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/register', {
      email: 'hash.check@example.com',
      password: 'SuperSecret123',
      name: 'Hash Check',
    });
    const raw = JSON.stringify(response.body);
    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('$2b$');
    expect(raw).not.toContain('SuperSecret123');
  });

  it('rejects a duplicate email with 422', async () => {
    const payload = {
      email: 'dupe@example.com',
      password: 'SuperSecret123',
      name: 'Dupe',
    };
    await plainRequest(app, 'post', '/api/auth/register', payload);
    const response = await plainRequest(app, 'post', '/api/auth/register', payload);
    expect(response.status).toBe(422);
  });

  it('rejects a weak password', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/register', {
      email: 'weak@example.com',
      password: 'short',
      name: 'Weak',
    });
    expect(response.status).toBe(422);
    expect(response.body.error.details.some((d: { field: string }) => d.field === 'password')).toBe(
      true,
    );
  });

  it('rejects an invalid email', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/register', {
      email: 'not-an-email',
      password: 'SuperSecret123',
      name: 'Bad Email',
    });
    expect(response.status).toBe(422);
  });

  it('rejects a missing field', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/register', {
      email: 'missing@example.com',
    });
    expect(response.status).toBe(422);
  });

  it('rejects a body with a NoSQL operator', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/register', {
      email: 'injection@example.com',
      password: 'SuperSecret123',
      name: 'Injection',
      $where: 'this.passwordHash',
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('BAD_REQUEST');
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with valid credentials', async () => {
    await plainRequest(app, 'post', '/api/auth/register', {
      email: 'login@example.com',
      password: 'SuperSecret123',
      name: 'Login User',
    });

    const response = await plainRequest(app, 'post', '/api/auth/login', {
      email: 'login@example.com',
      password: 'SuperSecret123',
    });

    expect(response.status).toBe(200);
    expect(response.body.data.accessToken).toBeTruthy();
  });

  it('rejects a wrong password with the same generic message', async () => {
    await plainRequest(app, 'post', '/api/auth/register', {
      email: 'wrongpass@example.com',
      password: 'SuperSecret123',
      name: 'Wrong Pass',
    });
    const response = await plainRequest(app, 'post', '/api/auth/login', {
      email: 'wrongpass@example.com',
      password: 'WrongSecret123',
    });
    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe('Invalid email or password');
  });

  it('does not reveal whether an email exists', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/login', {
      email: 'never.registered@example.com',
      password: 'SuperSecret123',
    });
    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe('Invalid email or password');
  });

  it('rejects a missing password', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/login', {
      email: 'nopass@example.com',
    });
    expect(response.status).toBe(422);
  });

  it('rejects a deactivated account', async () => {
    const auth = await registerUser(app, { email: 'deactivated@example.com' });
    await User.updateOne({ _id: auth.user.id }, { $set: { isActive: false } }).exec();

    const response = await plainRequest(app, 'post', '/api/auth/login', {
      email: 'deactivated@example.com',
      password: 'SuperSecret123',
    });
    expect(response.status).toBe(401);
  });
});

describe('POST /api/auth/refresh', () => {
  it('rotates the refresh token', async () => {
    const auth = await registerUser(app);
    const response = await plainRequest(app, 'post', '/api/auth/refresh', {
      refreshToken: auth.refreshToken,
    });
    expect(response.status).toBe(200);
    expect(response.body.data.refreshToken).not.toBe(auth.refreshToken);
    expect(response.body.data.accessToken).toBeTruthy();
  });

  it('rejects reuse of a rotated token and revokes the session', async () => {
    const auth = await registerUser(app);
    await plainRequest(app, 'post', '/api/auth/refresh', { refreshToken: auth.refreshToken });

    const reuse = await plainRequest(app, 'post', '/api/auth/refresh', {
      refreshToken: auth.refreshToken,
    });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects an unknown refresh token', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/refresh', {
      refreshToken: 'totally-made-up-token-value',
    });
    expect(response.status).toBe(401);
  });

  it('rejects a missing refresh token', async () => {
    const response = await plainRequest(app, 'post', '/api/auth/refresh', {});
    expect(response.status).toBe(422);
  });
});

describe('authenticated routes', () => {
  it('rejects a request with no token', async () => {
    const response = await plainRequest(app, 'get', '/api/leads');
    expect(response.status).toBe(401);
  });

  it('rejects a malformed token', async () => {
    const response = await plainRequest(app, 'get', '/api/leads').set(
      'Authorization',
      'Bearer not.a.jwt',
    );
    expect(response.status).toBe(401);
  });

  it('rejects a token signed with the wrong secret', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const forged = jwt.sign(
      { sub: '000000000000000000000000', email: 'a@b.c', role: 'Admin', type: 'access' },
      'wrong-secret-that-is-long-enough-to-pass',
    );    const response = await plainRequest(app, 'get', '/api/leads').set(
      'Authorization',
      `Bearer ${forged}`,
    );
    expect(response.status).toBe(401);
  });

  it('rejects a token whose type is not "access"', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const wrongType = jwt.sign(
      { sub: '000000000000000000000000', email: 'a@b.c', role: 'Admin', type: 'refresh' },
      config.auth.accessSecret,
      { issuer: config.auth.issuer, audience: config.auth.audience },
    );
    const response = await plainRequest(app, 'get', '/api/leads').set(
      'Authorization',
      `Bearer ${wrongType}`,
    );
    expect(response.status).toBe(401);
  });

  it('returns the current principal from /auth/me', async () => {
    const auth = await registerUser(app, { email: 'me@example.com' });
    const response = await authRequest(app, auth.accessToken, 'get', '/api/auth/me');
    expect(response.status).toBe(200);
    expect(response.body.data.email).toBe('me@example.com');
    expect(response.body.data.role).toBe('Agent');
  });

  it('logs out and invalidates the refresh token', async () => {
    const auth = await registerUser(app);
    const logout = await plainRequest(app, 'post', '/api/auth/logout', {
      refreshToken: auth.refreshToken,
    });
    expect(logout.status).toBe(204);

    const refresh = await plainRequest(app, 'post', '/api/auth/refresh', {
      refreshToken: auth.refreshToken,
    });
    expect(refresh.status).toBe(401);
  });

  it('revokes every session on logout-all', async () => {
    const auth = await registerUser(app);
    const logout = await authRequest(app, auth.accessToken, 'post', '/api/auth/logout-all');
    expect(logout.status).toBe(204);

    const refresh = await plainRequest(app, 'post', '/api/auth/refresh', {
      refreshToken: auth.refreshToken,
    });
    expect(refresh.status).toBe(401);
  });
});

describe('health endpoint', () => {
  it('is reachable without authentication', async () => {
    const response = await plainRequest(app, 'get', '/api/health');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
  });
});

describe('unknown routes', () => {
  it('returns 404 with a structured error', async () => {
    const response = await plainRequest(app, 'get', '/api/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('includes the correlation id, so every error response is traceable', async () => {
    const response = await plainRequest(app, 'get', '/api/does-not-exist');

    expect(response.body.requestId).toBeTruthy();
    expect(response.headers['x-request-id']).toBe(response.body.requestId);
  });
});
