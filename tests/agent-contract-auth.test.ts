import { describe, expect, it } from "vitest";
import {
  AgentAuthError,
  AgentBootstrapAuthenticator,
  AgentTaskTokenService,
  InMemoryAgentTaskTokenRepository,
  type AgentTaskTokenRecord
} from "../src/core/agent/auth.js";
import {
  AgentContractError,
  assertAgentExecutionContractIntegrity,
  createAgentExecutionContract
} from "../src/core/agent/contracts.js";
import { sha256 } from "../src/core/lib/hash.js";

const BOOTSTRAP_TOKEN = "bootstrap_abcdefghijklmnopqrstuvwxyz012345";
const SIGNING_SECRET = "agent-task-signing-secret-at-least-32-characters";

describe("AgentExecutionContract", () => {
  it("content-addresses and deeply freezes exact capability locks", () => {
    const contract = makeContract();

    expect(contract.contractHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(Object.isFrozen(contract)).toBe(true);
    expect(Object.isFrozen(contract.capabilityLock)).toBe(true);
    expect(Object.isFrozen(contract.capabilityLock[0])).toBe(true);
    expect(contract.capabilityLock[1].exposure).toBe("verification_only");
    expect(assertAgentExecutionContractIntegrity(contract)).toBe(contract);
  });

  it("rejects a changed lock without a matching contract hash", () => {
    const original = makeContract();
    const tampered = {
      ...original,
      capabilityLock: [{ ...original.capabilityLock[0], packageId: "pkg_other" }, original.capabilityLock[1]]
    };

    expect(() => assertAgentExecutionContractIntegrity(tampered)).toThrow(AgentContractError);
  });
});

describe("external Agent authentication", () => {
  it("authorizes task creation with a timing-safe bootstrap token hash", () => {
    const authenticator = new AgentBootstrapAuthenticator({
      credentials: [{ token: BOOTSTRAP_TOKEN, agentId: "agent_1", workspaceId: "workspace_1" }]
    });

    expect(authenticator.authorizeBearer(`Bearer ${BOOTSTRAP_TOKEN}`)).toEqual({
      agentId: "agent_1",
      workspaceId: "workspace_1"
    });
    expect(() => authenticator.authorizeBearer("Bearer bootstrap_wrong_token_1234567890"))
      .toThrowError(expect.objectContaining({ code: "AgentBootstrapCredentialInvalid" }));
  });

  it("issues a scoped token while persisting only its hash and JTI", () => {
    const repository = new InspectableTokenRepository();
    const service = createTokenService(repository);
    const grant = issue(service, ["contract:read", "decision:write"]);

    expect(grant.token.split(".")).toHaveLength(3);
    expect(grant.claims).toMatchObject({
      agentId: "agent_1",
      workspaceId: "workspace_1",
      taskId: "task_1",
      contractId: "agent_contract_1",
      contractRevision: 3,
      scopes: ["contract:read", "decision:write"]
    });
    expect(repository.lastRecord).toBeDefined();
    expect(repository.lastRecord?.tokenHash).toBe(sha256(grant.token));
    expect(repository.lastRecord?.jti).toBe(grant.claims.jti);
    expect(JSON.stringify(repository.lastRecord)).not.toContain(grant.token);

    expect(service.authenticateBearer(`Bearer ${grant.token}`, {
      taskId: "task_1",
      contractId: "agent_contract_1",
      contractRevision: 3,
      requiredScopes: ["decision:write"]
    })).toEqual(grant.claims);
  });

  it.each([
    ["another task", { taskId: "task_2", contractRevision: 3, requiredScopes: ["contract:read"] as const }, "AgentTaskTokenBindingMismatch"],
    ["another revision", { taskId: "task_1", contractRevision: 4, requiredScopes: ["contract:read"] as const }, "AgentTaskTokenBindingMismatch"],
    ["missing scope", { taskId: "task_1", contractRevision: 3, requiredScopes: ["receipt:read"] as const }, "AgentTaskTokenScopeForbidden"]
  ])("rejects %s", (_label, expectation, code) => {
    const service = createTokenService(new InMemoryAgentTaskTokenRepository());
    const grant = issue(service, ["contract:read"]);

    expectAuthCode(
      () => service.authenticateBearer(`Bearer ${grant.token}`, expectation),
      code
    );
  });

  it("rejects token tampering before trusting claims", () => {
    const service = createTokenService(new InMemoryAgentTaskTokenRepository());
    const grant = issue(service);
    const [header, payload, signature] = grant.token.split(".");
    const tampered = `${header}.${payload}.${signature.slice(0, -1)}${signature.endsWith("a") ? "b" : "a"}`;

    expectAuthCode(
      () => service.authenticateBearer(`Bearer ${tampered}`, expected("contract:read")),
      "AgentTaskTokenInvalid"
    );
  });

  it("rejects expiration and revocation", () => {
    let now = new Date("2026-07-20T00:00:00.000Z");
    const repository = new InMemoryAgentTaskTokenRepository();
    const service = createTokenService(repository, () => now);
    const expired = issue(service);
    now = new Date("2026-07-20T00:01:01.000Z");
    expectAuthCode(
      () => service.authenticateBearer(`Bearer ${expired.token}`, expected("contract:read")),
      "AgentTaskTokenExpired"
    );

    now = new Date("2026-07-20T01:00:00.000Z");
    const revoked = issue(service);
    service.revoke(revoked.claims.jti);
    expectAuthCode(
      () => service.authenticateBearer(`Bearer ${revoked.token}`, expected("contract:read")),
      "AgentTaskTokenRevoked"
    );
  });
});

function makeContract() {
  return createAgentExecutionContract({
    id: "agent_contract_1",
    taskId: "task_1",
    revision: 1,
    status: "active",
    goal: "Create a calendar plan and prove the result",
    input: { destination: "Seattle" },
    constraints: { timezone: "UTC" },
    capabilityLock: [
      {
        semanticId: "calendar.event.create",
        version: "1.0.0",
        definitionId: "cap_create",
        packageId: "pkg_create",
        releaseId: "release_create",
        contractHash: sha256("create contract"),
        packageDigest: sha256("create package"),
        risk: "reversible_write",
        maxCalls: 1,
        exposure: "agent"
      },
      {
        semanticId: "calendar.event.get",
        version: "1.0.0",
        definitionId: "cap_get",
        packageId: "pkg_get",
        releaseId: "release_get",
        contractHash: sha256("get contract"),
        packageDigest: sha256("get package"),
        risk: "read",
        maxCalls: 2,
        exposure: "verification_only"
      }
    ],
    budgets: {
      maxSteps: 8,
      maxCalls: 3,
      maxWriteCalls: 1,
      maxDenials: 1,
      maxDurationMs: 300_000
    },
    outputSchema: { type: "object", required: ["eventId"] },
    successAssertions: ["The calendar event exists after creation"],
    minimumEvidenceStrength: "strong",
    createdAt: "2026-07-20T00:00:00.000Z"
  });
}

function createTokenService(
  repository: InMemoryAgentTaskTokenRepository | InspectableTokenRepository,
  now: () => Date = () => new Date("2026-07-20T00:00:00.000Z")
) {
  return new AgentTaskTokenService(repository, {
    signingSecret: SIGNING_SECRET,
    ttlSeconds: 60,
    now,
    createJti: () => "abcdefghijklmnopqrstuvwx"
  });
}

function issue(
  service: AgentTaskTokenService,
  scopes: Parameters<AgentTaskTokenService["issue"]>[0]["scopes"] = ["contract:read"]
) {
  return service.issue({
    agentId: "agent_1",
    workspaceId: "workspace_1",
    taskId: "task_1",
    contractId: "agent_contract_1",
    contractRevision: 3,
    scopes
  });
}

function expected(scope: "contract:read" | "decision:write") {
  return { taskId: "task_1", contractRevision: 3, requiredScopes: [scope] as const };
}

function expectAuthCode(operation: () => unknown, code: string): void {
  try {
    operation();
    throw new Error("Expected authentication to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(AgentAuthError);
    expect((error as AgentAuthError).code).toBe(code);
  }
}

class InspectableTokenRepository extends InMemoryAgentTaskTokenRepository {
  lastRecord?: AgentTaskTokenRecord;

  override put(record: AgentTaskTokenRecord): void {
    this.lastRecord = record;
    super.put(record);
  }
}
