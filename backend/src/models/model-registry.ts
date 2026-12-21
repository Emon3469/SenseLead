/**
 * Typed model registry helper.
 *
 * `mongoose.models` is typed as a loose `Record<string, Model<any>>`, so casting
 * it inline produces awkward union types at every call site. This helper keeps
 * the cast in one place and returns the concrete model type.
 */
import mongoose, { type Model } from 'mongoose';

/**
 * Returns the already-registered model, or registers it via `create`.
 *
 * The schema argument is accepted for symmetry with the mongoose API but is
 * deliberately typed loosely: a `Schema<Attrs>` is not assignable to
 * `Schema<any, Model<any>>` under strict variance, and the model type is
 * already supplied by the caller.
 */
export function getModel<T, TModel extends Model<T>>(
  name: string,
  _schema: unknown,
  create: () => TModel,
): TModel {
  const existing = mongoose.models[name] as TModel | undefined;
  return existing ?? create();
}

/** Returns the already-registered model or `null` without creating one. */
export function findModel<T, TModel extends Model<T>>(name: string): TModel | null {
  return (mongoose.models[name] as TModel | undefined) ?? null;
}
