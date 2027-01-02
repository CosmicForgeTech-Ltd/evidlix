import { kvs, WhereConditions } from '@forge/kvs';

export interface Page<T> {
  results: { key: string; value: T }[];
  nextCursor?: string;
}

/** The slice of Forge storage the app uses; tests supply an in-memory version. */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlDays?: number): Promise<void>;
  /** Writes only if the key does not exist yet, atomically. False when it does. */
  create<T>(key: string, value: T, ttlDays: number): Promise<boolean>;
  deleteMany(keys: string[]): Promise<void>;
  list<T>(prefix: string, limit: number, cursor?: string): Promise<Page<T>>;
}

export const forgeStore: Store = {
  get: (key) => kvs.get(key),
  set: (key, value, ttlDays) =>
    kvs.set(key, value, ttlDays ? { ttl: { value: ttlDays, unit: 'DAYS' } } : undefined),
  async create(key, value, ttlDays) {
    try {
      await kvs.set(key, value, {
        ttl: { value: ttlDays, unit: 'DAYS' },
        keyPolicy: 'FAIL_IF_EXISTS',
      });
      return true;
    } catch (error) {
      // The error code is not documented, so ask whether the key is really taken.
      if ((await kvs.get(key)) !== undefined) return false;
      throw error;
    }
  },
  async deleteMany(keys) {
    for (let i = 0; i < keys.length; i += 25) {
      const result = await kvs.batchDelete(keys.slice(i, i + 25).map((key) => ({ key })));
      if (result.failedKeys.length > 0) throw new Error('batch delete incomplete');
    }
  },
  async list<T>(prefix: string, limit: number, cursor?: string) {
    let query = kvs.query().limit(limit);
    if (prefix) query = query.where('key', WhereConditions.beginsWith(prefix));
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany<T>();
    return { results: page.results, nextCursor: page.nextCursor };
  },
};
