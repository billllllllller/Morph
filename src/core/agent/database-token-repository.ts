import type { MorphDatabase } from "../storage/database.js";
import type {
  AgentTaskTokenRecord,
  AgentTaskTokenRepository
} from "./auth.js";

const ENTITY_KIND = "agent_task_token";

/**
 * Durable task-token registry backed by Morph's entity store. Only the token
 * hash and immutable authority bindings are persisted; the raw Bearer token is
 * returned once to the external Agent and never reaches this repository.
 */
export class DatabaseAgentTaskTokenRepository implements AgentTaskTokenRepository {
  constructor(private readonly db: MorphDatabase) {}

  put(record: AgentTaskTokenRecord): void {
    const existing = this.db.get<AgentTaskTokenRecord>(ENTITY_KIND, record.jti)?.data;
    if (existing && existing.tokenHash !== record.tokenHash) {
      throw new Error("Agent task token jti already belongs to a different grant");
    }
    this.db.put(ENTITY_KIND, record.jti, copyRecord(record), {
      status: record.revokedAt ? "revoked" : "active",
      workspaceId: record.workspaceId
    });
  }

  findByJti(jti: string): AgentTaskTokenRecord | undefined {
    const record = this.db.get<AgentTaskTokenRecord>(ENTITY_KIND, jti)?.data;
    return record ? copyRecord(record) : undefined;
  }

  revoke(jti: string, revokedAt: string): void {
    const entity = this.db.get<AgentTaskTokenRecord>(ENTITY_KIND, jti);
    if (!entity) return;
    this.db.put(
      ENTITY_KIND,
      jti,
      copyRecord({ ...entity.data, revokedAt }),
      { status: "revoked", workspaceId: entity.workspaceId }
    );
  }
}

function copyRecord(record: AgentTaskTokenRecord): AgentTaskTokenRecord {
  return Object.freeze({ ...record, scopes: Object.freeze([...record.scopes]) });
}
