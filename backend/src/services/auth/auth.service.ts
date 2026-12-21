/**
 * Auth service — registration, login, token rotation and revocation.
 *
 * Security notes:
 *  - Passwords are hashed with bcrypt (cost configurable, lowered in tests).
 *  - Refresh tokens are opaque, stored hashed, rotated on every use, and
 *    reusable-token detection revokes the whole family.
 *  - Login responses never reveal whether an email exists (same message and
 *    comparable timing for both failure modes).
 */
import bcrypt from 'bcryptjs';
import { config } from '../../config/index.js';
import { childLogger } from '../../config/logger.js';
import { RefreshToken } from '../../models/refresh-token.model.js';
import { User, type UserDocument } from '../../models/user.model.js';
import { UnauthenticatedError, ValidationError } from '../../utils/errors.js';
import { bcryptRounds, normalizeEmail, randomToken, sha256 } from '../../utils/helpers.js';
import { signAccessToken } from '../../middleware/auth.js';

const log = childLogger('auth-service');

export interface RegisterInput {
  email: string;
  password: string;
  name: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface TokenBundle {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface AuthResult {
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
  };
  /**
   * Flat token payload.
   *
   * Tokens are returned at the top level of the response body so clients can
   * read `data.accessToken` without unwrapping a nested object.
   */
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface RequestContext {
  ip?: string | null;
  userAgent?: string | null;
}

export class AuthService {
  async register(input: RegisterInput, context: RequestContext = {}): Promise<AuthResult> {
    const email = normalizeEmail(input.email);

    const existing = await User.findOne({ email }).exec();
    if (existing) {
      throw new ValidationError('An account with this email already exists', [
        { field: 'email', message: 'Email is already registered', code: 'duplicate' },
      ]);
    }

    const passwordHash = await bcrypt.hash(input.password, bcryptRounds());
    const user = await User.create({
      email,
      passwordHash,
      name: input.name,
      role: 'Agent',
      isActive: true,
    });

    const tokens = await this.issueTokens(user, context);

    log.info({ userId: String(user._id) }, 'User registered');
    return { user: this.toPublic(user), ...tokens };
  }

  async login(input: LoginInput, context: RequestContext = {}): Promise<AuthResult> {
    const email = normalizeEmail(input.email);

    const user = await User.findOne({ email }).select('+passwordHash').exec();

    // Always run a bcrypt comparison so the timing does not reveal whether the
    // account exists. The dummy hash is a valid bcrypt hash of a random value.
    const hashToCompare = user?.passwordHash ?? DUMMY_HASH;
    const passwordMatches = await bcrypt.compare(input.password, hashToCompare);

    if (!user || !passwordMatches) {
      throw new UnauthenticatedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new UnauthenticatedError('This account has been deactivated', 'INVALID_CREDENTIALS');
    }

    user.lastLoginAt = new Date();
    await user.save();

    const tokens = await this.issueTokens(user, context);
    log.info({ userId: String(user._id) }, 'User logged in');
    return { user: this.toPublic(user), ...tokens };
  }

  /**
   * Rotates a refresh token.
   * The presented token is revoked and a new one is issued. If a revoked token
   * is presented again, the whole session family is revoked as a precaution.
   */
  async refresh(refreshToken: string, context: RequestContext = {}): Promise<TokenBundle> {
    if (!refreshToken) {
      throw new UnauthenticatedError('Refresh token is required');
    }

    const tokenHash = sha256(refreshToken);
    const stored = await RefreshToken.findOne({ tokenHash }).exec();

    if (!stored) {
      throw new UnauthenticatedError('Invalid refresh token', 'TOKEN_INVALID');
    }

    if (stored.revokedAt) {
      // Reuse of a rotated token: assume compromise and revoke the family.
      log.warn({ userId: String(stored.userId) }, 'Refresh token reuse detected; revoking session');
      await RefreshToken.updateMany(
        { userId: stored.userId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      ).exec();
      throw new UnauthenticatedError('Refresh token has already been used', 'TOKEN_INVALID');
    }

    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new UnauthenticatedError('Refresh token has expired', 'TOKEN_EXPIRED');
    }

    const user = await User.findById(stored.userId).exec();
    if (!user || !user.isActive) {
      throw new UnauthenticatedError('Account is not available', 'INVALID_CREDENTIALS');
    }

    const nextRefresh = randomToken();
    stored.revokedAt = new Date();
    stored.replacedBy = sha256(nextRefresh);
    await stored.save();

    await RefreshToken.create({
      userId: user._id,
      tokenHash: sha256(nextRefresh),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      revokedAt: null,
      replacedBy: null,
      userAgent: context.userAgent ?? null,
      ip: context.ip ?? null,
    });

    return {
      accessToken: signAccessToken(user),
      refreshToken: nextRefresh,
      expiresIn: config.auth.accessTtl,
    };
  }

  /** Revokes a single refresh token (sign out on one device). */
  async logout(refreshToken: string): Promise<void> {
    if (!refreshToken) return;
    await RefreshToken.updateOne(
      { tokenHash: sha256(refreshToken), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
  }

  /** Revokes every active session for a user. */
  async logoutAll(userId: string): Promise<void> {
    await RefreshToken.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
  }

  /** Lists a user's active sessions. */
  async listSessions(userId: string) {
    return RefreshToken.find({ userId, revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 })
      .select('-tokenHash')
      .lean()
      .exec();
  }

  async issueTokens(user: UserDocument, context: RequestContext = {}): Promise<TokenBundle> {
    const refreshToken = randomToken();
    await RefreshToken.create({
      userId: user._id,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      revokedAt: null,
      replacedBy: null,
      userAgent: context.userAgent ?? null,
      ip: context.ip ?? null,
    });

    return {
      accessToken: signAccessToken(user),
      refreshToken,
      expiresIn: config.auth.accessTtl,
    };
  }

  private toPublic(user: UserDocument) {
    return {
      id: String(user._id),
      email: user.email,
      name: user.name,
      role: user.role,
    };
  }
}

/**
 * A valid bcrypt hash of an unguessable value. Used to equalise the timing of
 * a login attempt for an unknown email.
 */
const DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.qQ1VrBnJpk1JQBh9RY4tZ8w3/vwYrFa';

const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
