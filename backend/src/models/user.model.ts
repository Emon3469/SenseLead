/**
 * User model — authentication principals and role holders.
 *
 * Passwords are stored only as bcrypt hashes. The `passwordHash` field is
 * `select: false` so it can never leak through an accidental `find()`.
 */
import mongoose, { Schema, type Model, type HydratedDocument } from 'mongoose';
import { USER_ROLES, type UserRole } from '../domain/enums.js';
import { getModel } from './model-registry.js';

export interface UserAttrs {
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
  isActive: boolean;
  lastLoginAt?: Date | null;
}

export interface UserMethods {
  comparePassword(candidate: string): Promise<boolean>;
}

export interface UserModelType extends Model<UserAttrs, unknown, UserMethods> {
  /** Returns the public projection of a user (never includes the hash). */
  toPublicJSON(user: UserDocument): PublicUser;
}

export type UserDocument = HydratedDocument<UserAttrs, UserMethods>;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isActive: boolean;
  lastLoginAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const userSchema = new Schema<UserAttrs, UserModelType, UserMethods>(
  {
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
      index: true,
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
      select: false,
    },
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: 120,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      default: 'Agent',
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    lastLoginAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        delete ret.passwordHash;
        return ret;
      },
    },
  },
);

userSchema.methods.comparePassword = async function (candidate: string): Promise<boolean> {
  // Imported lazily to keep the model free of heavy module side effects.
  const bcrypt = await import('bcryptjs');
  return bcrypt.compare(candidate, this.passwordHash);
};

userSchema.methods.toPublicJSON = function (): PublicUser {
  const obj = this.toJSON() as unknown as PublicUser & { _id: unknown };
  return {
    id: String(obj.id ?? this._id),
    email: obj.email,
    name: obj.name,
    role: obj.role,
    isActive: obj.isActive,
    lastLoginAt: obj.lastLoginAt ?? null,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
};

export const User = getModel<UserAttrs, UserModelType>(
  'User',
  userSchema,
  () => mongoose.model<UserAttrs, UserModelType>('User', userSchema),
);
