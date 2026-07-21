import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface StoredEntity<T> {
  id: string;
  kind: string;
  workspaceId: string;
  status: string;
  data: T;
  createdAt: string;
  updatedAt: string;
}

export interface StoredEvent<T = unknown> {
  id: number;
  streamId: string;
  sequence: number;
  type: string;
  payload: T;
  createdAt: string;
}

interface EntityRow {
  id: string;
  kind: string;
  workspace_id: string;
  status: string;
  data: string;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  id: number;
  stream_id: string;
  sequence: number;
  type: string;
  payload: string;
  created_at: string;
}

export class MorphDatabase {
  readonly sqlite: DatabaseSync;
  private transactionDepth = 0;

  constructor(path = process.env.MORPH_DB_PATH ?? resolve(".morph/morph.db")) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS entities (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        workspace_id TEXT NOT NULL DEFAULT 'demo',
        status TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      );
      CREATE INDEX IF NOT EXISTS idx_entities_kind_updated
        ON entities(kind, updated_at DESC);

      CREATE TABLE IF NOT EXISTS stream_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(stream_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS idx_stream_events_stream_sequence
        ON stream_events(stream_id, sequence);
    `);
  }

  put<T>(
    kind: string,
    id: string,
    data: T,
    options: { status?: string; workspaceId?: string } = {}
  ): StoredEntity<T> {
    const existing = this.get<T>(kind, id);
    const now = new Date().toISOString();
    const status = options.status ?? this.readStatus(data) ?? existing?.status ?? "active";
    const workspaceId = options.workspaceId ?? existing?.workspaceId ?? "demo";
    const createdAt = existing?.createdAt ?? now;

    this.sqlite
      .prepare(`
        INSERT INTO entities(kind, id, workspace_id, status, data, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(kind, id) DO UPDATE SET
          workspace_id = excluded.workspace_id,
          status = excluded.status,
          data = excluded.data,
          updated_at = excluded.updated_at
      `)
      .run(kind, id, workspaceId, status, JSON.stringify(data), createdAt, now);

    return { id, kind, workspaceId, status, data, createdAt, updatedAt: now };
  }

  get<T>(kind: string, id: string): StoredEntity<T> | undefined {
    const row = this.sqlite
      .prepare("SELECT * FROM entities WHERE kind = ? AND id = ?")
      .get(kind, id) as EntityRow | undefined;
    return row ? this.mapEntity<T>(row) : undefined;
  }

  list<T>(
    kind: string,
    options: { status?: string; workspaceId?: string } = {}
  ): Array<StoredEntity<T>> {
    const clauses = ["kind = ?"];
    const args: string[] = [kind];
    if (options.status) {
      clauses.push("status = ?");
      args.push(options.status);
    }
    if (options.workspaceId) {
      clauses.push("workspace_id = ?");
      args.push(options.workspaceId);
    }
    const rows = this.sqlite
      .prepare(`SELECT * FROM entities WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC`)
      .all(...args) as unknown as EntityRow[];
    return rows.map((row) => this.mapEntity<T>(row));
  }

  delete(kind: string, id: string): boolean {
    const result = this.sqlite.prepare("DELETE FROM entities WHERE kind = ? AND id = ?").run(kind, id);
    return result.changes > 0;
  }

  appendEvent<T>(streamId: string, type: string, payload: T): StoredEvent<T> {
    return this.transaction(() => {
      const next = this.sqlite
        .prepare("SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM stream_events WHERE stream_id = ?")
        .get(streamId) as { sequence: number };
      const createdAt = new Date().toISOString();
      const result = this.sqlite
        .prepare("INSERT INTO stream_events(stream_id, sequence, type, payload, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(streamId, next.sequence, type, JSON.stringify(payload), createdAt);
      return {
        id: Number(result.lastInsertRowid),
        streamId,
        sequence: next.sequence,
        type,
        payload,
        createdAt
      };
    });
  }

  listEvents<T = unknown>(streamId: string, afterSequence = 0): Array<StoredEvent<T>> {
    const rows = this.sqlite
      .prepare("SELECT * FROM stream_events WHERE stream_id = ? AND sequence > ? ORDER BY sequence ASC")
      .all(streamId, afterSequence) as unknown as EventRow[];
    return rows.map((row) => ({
      id: row.id,
      streamId: row.stream_id,
      sequence: row.sequence,
      type: row.type,
      payload: JSON.parse(row.payload) as T,
      createdAt: row.created_at
    }));
  }

  transaction<T>(operation: () => T): T {
    const depth = this.transactionDepth;
    const savepoint = `morph_nested_${depth}`;
    if (depth === 0) this.sqlite.exec("BEGIN IMMEDIATE");
    else this.sqlite.exec(`SAVEPOINT ${savepoint}`);
    this.transactionDepth += 1;
    try {
      const result = operation();
      if (depth === 0) this.sqlite.exec("COMMIT");
      else this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint}`);
      this.transactionDepth = depth;
      return result;
    } catch (error) {
      this.transactionDepth = depth;
      if (depth === 0) this.sqlite.exec("ROLLBACK");
      else {
        this.sqlite.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
      throw error;
    }
  }

  clear(): void {
    this.sqlite.exec("DELETE FROM stream_events; DELETE FROM entities;");
  }

  close(): void {
    this.sqlite.close();
  }

  private mapEntity<T>(row: EntityRow): StoredEntity<T> {
    return {
      id: row.id,
      kind: row.kind,
      workspaceId: row.workspace_id,
      status: row.status,
      data: JSON.parse(row.data) as T,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private readStatus(data: unknown): string | undefined {
    if (!data || typeof data !== "object") return undefined;
    const status = (data as Record<string, unknown>).status;
    return typeof status === "string" ? status : undefined;
  }
}
