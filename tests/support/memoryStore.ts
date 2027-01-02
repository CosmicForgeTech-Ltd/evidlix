import type { Page, Store } from '../../src/storage/store';

/** One instance stands for one Forge installation: storage is never shared. */
export class MemoryStore implements Store {
  readonly data = new Map<string, unknown>();
  readonly ttl = new Map<string, number | undefined>();
  failing = false;

  private check() {
    if (this.failing) throw new Error('SENSITIVE backend detail');
  }
  async get<T>(key: string) {
    this.check();
    await Promise.resolve();
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  async set<T>(key: string, value: T, ttlDays?: number) {
    this.check();
    await Promise.resolve();
    // The key pattern and value size Forge enforces.
    if (!/^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/.test(key) || key.length > 500) throw new Error('bad key');
    if (JSON.stringify(value).length > 240 * 1024) throw new Error('value too large');
    this.data.set(key, structuredClone(value));
    this.ttl.set(key, ttlDays);
  }
  /** Checks and writes without giving way in between, like Forge's FAIL_IF_EXISTS. */
  async create<T>(key: string, value: T, ttlDays: number) {
    this.check();
    await Promise.resolve();
    if (this.data.has(key)) return false;
    this.data.set(key, structuredClone(value));
    this.ttl.set(key, ttlDays);
    return true;
  }
  async deleteMany(keys: string[]) {
    this.check();
    await Promise.resolve();
    keys.forEach((key) => this.data.delete(key));
  }
  async list<T>(prefix: string, limit: number, cursor?: string): Promise<Page<T>> {
    this.check();
    await Promise.resolve();
    const keys = [...this.data.keys()].filter((key) => key.startsWith(prefix)).sort();
    const start = Number(cursor ?? 0);
    return {
      results: keys
        .slice(start, start + limit)
        .map((key) => ({ key, value: structuredClone(this.data.get(key)) as T })),
      nextCursor: start + limit < keys.length ? String(start + limit) : undefined,
    };
  }
}
