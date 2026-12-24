export class LruCache<K, V> {
	private readonly entries = new Map<K, { value: V; expiresAt?: number }>();

	constructor(
		private readonly maxEntries: number,
		private readonly defaultTtlMs?: number,
	) {}

	get(key: K, now = Date.now()): V | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
			this.entries.delete(key);
			return undefined;
		}
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}

	has(key: K, now = Date.now()): boolean {
		const entry = this.entries.get(key);
		if (!entry) return false;
		if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
			this.entries.delete(key);
			return false;
		}
		return true;
	}

	peek(key: K): V | undefined {
		return this.entries.get(key)?.value;
	}

	set(key: K, value: V, ttlMs = this.defaultTtlMs, now = Date.now()): void {
		this.entries.delete(key);
		while (this.entries.size >= this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.entries.delete(oldest);
		}
		this.entries.set(key, {
			value,
			...(ttlMs !== undefined && { expiresAt: now + ttlMs }),
		});
	}

	delete(key: K): boolean {
		return this.entries.delete(key);
	}

	clear(): void {
		this.entries.clear();
	}

	get size(): number {
		return this.entries.size;
	}
}
