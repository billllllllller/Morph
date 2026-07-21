import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease
} from "../../shared/contracts.js";
import type { ExecutionPermit } from "./types.js";
import type { DemoCalendarEvent } from "./types.js";
import {
  DemoCalendarProvider,
  type CreateDemoCalendarEventInput
} from "./demo-calendar.js";
import { RuntimeError } from "./errors.js";

/**
 * The exact, integrity-checked capability artifacts selected by the runtime.
 * Adapters must match this complete binding rather than dispatching only by a
 * caller-supplied semantic ID.
 */
export interface CapabilityExecutionBinding {
  definition: CapabilityDefinition;
  package: CapabilityPackage;
  release: CapabilityRelease;
}

/** Safe, persistable connection metadata. It never contains credentials. */
export interface ConnectionBinding {
  connectionRef: string;
  targetAccountRef: string;
  scopes: string[];
}

/**
 * An execution-only connection handle. `opaque` may contain a token, client,
 * browser session, or other secret-bearing value and must never be persisted,
 * emitted, or included in a receipt.
 */
export interface OpaqueConnectionHandle extends ConnectionBinding {
  opaque: unknown;
}

export interface ConnectionPlanRequest {
  capability: CapabilityExecutionBinding;
  taskId: string;
  taskInput: Record<string, unknown>;
  capabilityInput: Record<string, unknown>;
  requestedTargetAccountRef?: string;
}

export interface ConnectionResolver {
  plan(request: ConnectionPlanRequest): ConnectionBinding;
  resolve(binding: ConnectionBinding, capability: CapabilityExecutionBinding): OpaqueConnectionHandle;
  release(handle: OpaqueConnectionHandle): void;
}

export interface ProviderPreviewContext {
  capability: CapabilityExecutionBinding;
  input: Record<string, unknown>;
  connection: ConnectionBinding;
}

export interface ProviderInvocationContext {
  capability: CapabilityExecutionBinding;
  input: Record<string, unknown>;
  connection: OpaqueConnectionHandle;
  permit: ExecutionPermit;
}

export interface ProviderVerificationPlanContext {
  writeCapability: CapabilityExecutionBinding;
  readCapability: CapabilityExecutionBinding;
  approvedInput: Record<string, unknown>;
  writeConnection: ConnectionBinding;
  readConnection: ConnectionBinding;
}

export interface ProviderReadbackInputContext extends ProviderVerificationPlanContext {
  effectOutput: unknown;
  assertion: string;
}

export interface ProviderVerificationContext extends ProviderReadbackInputContext {
  readbackInput: Record<string, unknown>;
  readbackOutput: unknown;
}

export interface ProviderVerificationResult {
  passed: boolean;
  assertion: string;
  detail: string;
  evidence: {
    label: string;
    value: unknown;
    strength: "strong" | "medium" | "weak";
  };
  receiptSummary: string;
}

export interface ProviderReceiptContext {
  outcome: "verified" | "verification_failed" | "unknown" | "effect_failed";
  approvedInput: Record<string, unknown>;
  effectOutput?: unknown;
  readbackOutput?: unknown;
  detail?: string;
}

export interface ProviderAdapter {
  readonly id: string;
  supports(capability: CapabilityExecutionBinding): boolean;
  validateInput(context: ProviderPreviewContext): void;
  previewEffect(context: ProviderPreviewContext): Record<string, unknown>;
  invoke(context: ProviderInvocationContext): unknown;
  verificationAssertion(context: ProviderVerificationPlanContext): string;
  buildReadbackInput(context: ProviderReadbackInputContext): Record<string, unknown>;
  verifyReadback(context: ProviderVerificationContext): ProviderVerificationResult;
  receiptSummary(context: ProviderReceiptContext): string;
}

export interface ProviderAdapterRegistry {
  resolve(capability: CapabilityExecutionBinding): ProviderAdapter;
}

export class StaticProviderAdapterRegistry implements ProviderAdapterRegistry {
  constructor(private readonly adapters: readonly ProviderAdapter[]) {}

  resolve(capability: CapabilityExecutionBinding): ProviderAdapter {
    const adapter = this.adapters.find((candidate) => candidate.supports(capability));
    if (!adapter) {
      throw new RuntimeError(
        409,
        "ProviderAdapterUnavailable",
        `No provider adapter is registered for ${capability.definition.semanticId}`,
        {
          provider: capability.package.provider,
          implementationId: capability.package.implementation.id,
          implementationVersion: capability.package.version
        }
      );
    }
    return adapter;
  }
}

/** Demo-only resolver. A production resolver would exchange refs for vault data. */
export class DemoCalendarConnectionResolver implements ConnectionResolver {
  plan(request: ConnectionPlanRequest): ConnectionBinding {
    const connectionType = normalizeProvider(request.capability.definition.auth.connectionType);
    if (connectionType !== "demo_calendar" && connectionType !== "demo" && connectionType !== "none") {
      throw new RuntimeError(
        409,
        "ConnectionUnavailable",
        `No demo connection is available for ${request.capability.definition.auth.connectionType}`
      );
    }
    const taskSelectedAccount = connectionType !== "none" && nonEmptyString(request.taskInput.calendarName)
      ? request.taskInput.calendarName.trim()
      : undefined;
    const publicTarget = `${normalizeProvider(request.capability.package.provider) || "public"}:public`;
    const targetAccountRef =
      request.requestedTargetAccountRef?.trim()
      || taskSelectedAccount
      || (connectionType === "none" ? publicTarget : "demo-calendar:primary");
    return {
      connectionRef: connectionType === "none" ? "connection:none" : "demo-calendar-connection",
      targetAccountRef,
      scopes: normalizedScopes(request.capability.definition.auth.requiredScopes)
    };
  }

  resolve(binding: ConnectionBinding, capability: CapabilityExecutionBinding): OpaqueConnectionHandle {
    assertConnectionBinding(binding, capability);
    return {
      ...binding,
      scopes: [...binding.scopes],
      // Deliberately execution-only. The demo adapter needs no real credential.
      opaque: Object.freeze({ kind: binding.connectionRef === "connection:none" ? "public-demo-session" : "demo-calendar-session" })
    };
  }

  release(_handle: OpaqueConnectionHandle): void {
    // No-op for the in-process demo provider.
  }
}

export class DemoCalendarAdapter implements ProviderAdapter {
  readonly id = "morph.demo-calendar.v1";

  constructor(private readonly calendar: DemoCalendarProvider) {}

  supports(capability: CapabilityExecutionBinding): boolean {
    const provider = normalizeProvider(capability.package.provider);
    if (provider !== "demo_calendar" && provider !== "calendar_demo_morph_local") return false;
    if (capability.package.implementation.kind !== "demo" && capability.package.implementation.kind !== "official_api") {
      return false;
    }
    const supportedEntries: Record<string, string[]> = {
      "calendar.create_event": [
        "POST /calendars/{calendarId}/events",
        "demo-calendar:create-event"
      ],
      "calendar.get_event": [
        "GET /calendars/{calendarId}/events/{eventId}",
        "demo-calendar:get-event"
      ],
      "calendar.list_events": [
        "GET /calendars/{calendarId}/events",
        "demo-calendar:list-events"
      ]
    };
    return (supportedEntries[capability.definition.semanticId] ?? []).includes(
      capability.package.implementation.entry
    );
  }

  validateInput(context: ProviderPreviewContext): void {
    if (context.capability.definition.semanticId !== "calendar.create_event") return;
    const { input } = context;
    if (!nonEmptyString(input.title) || !nonEmptyString(input.start) || !nonEmptyString(input.end)) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar capability input is incomplete");
    }
    const start = Date.parse(input.start);
    const end = Date.parse(input.end);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar start and end must be valid dates");
    }
    if (end <= start) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar event end must be after start");
    }
  }

  previewEffect(context: ProviderPreviewContext): Record<string, unknown> {
    if (context.capability.definition.semanticId !== "calendar.create_event") {
      throw new RuntimeError(409, "EffectPreviewUnsupported", "This capability has no write-effect preview");
    }
    return {
      provider: "demo-calendar",
      operation: "create_event",
      title: context.input.title,
      start: context.input.start,
      end: context.input.end,
      location: context.input.location ?? null,
      notes: context.input.notes ?? null,
      targetCalendar: context.connection.targetAccountRef
    };
  }

  invoke(context: ProviderInvocationContext): unknown {
    assertConnectionBinding(context.connection, context.capability);
    const semanticId = context.capability.definition.semanticId;
    if (semanticId === "calendar.create_event") {
      return projectDemoCalendarEvent(this.calendar.createEvent(
        {
          ...(context.input as unknown as CreateDemoCalendarEventInput),
          calendarId: context.connection.targetAccountRef
        },
        context.permit.idempotencyKey
      ));
    }
    if (semanticId === "calendar.get_event") {
      const event = this.calendar.getEvent(
        String(context.input.eventId ?? context.input.id),
        context.connection.targetAccountRef
      );
      return event ? projectDemoCalendarEvent(event) : null;
    }
    if (semanticId === "calendar.list_events") {
      return {
        events: this.calendar
          .listEvents(context.connection.targetAccountRef)
          .map(projectDemoCalendarEvent)
      };
    }
    throw new RuntimeError(400, "CapabilityUnsupported", `Demo calendar does not implement ${semanticId}`);
  }

  verificationAssertion(context: ProviderVerificationPlanContext): string {
    if (
      context.writeCapability.definition.semanticId !== "calendar.create_event" ||
      context.readCapability.definition.semanticId !== "calendar.get_event"
    ) {
      throw new RuntimeError(409, "VerificationUnsupported", "Demo calendar requires create-event readback");
    }
    if (context.writeConnection.targetAccountRef !== context.readConnection.targetAccountRef) {
      throw new RuntimeError(409, "VerificationConnectionMismatch", "Readback must use the write target account");
    }
    return "calendar_event_matches";
  }

  buildReadbackInput(context: ProviderReadbackInputContext): Record<string, unknown> {
    const event = context.effectOutput as Partial<DemoCalendarEvent> | null;
    if (!event?.id) {
      throw new RuntimeError(409, "VerificationInputUnavailable", "Create event returned no event ID");
    }
    return { eventId: event.id };
  }

  verifyReadback(context: ProviderVerificationContext): ProviderVerificationResult {
    const event = context.readbackOutput as DemoCalendarEvent | null;
    const input = context.approvedInput;
    const passed =
      Boolean(event) &&
      event?.title === input.title &&
      event?.start === input.start &&
      event?.end === input.end &&
      (event?.location ?? undefined) === (input.location ?? undefined) &&
      (event?.notes ?? undefined) === (input.notes ?? undefined);
    return {
      passed,
      assertion: context.assertion,
      detail: passed ? "Readback matches the approved event" : "Readback did not match the approved event",
      evidence: {
        label: "Calendar event readback",
        value: context.readbackOutput,
        strength: "strong"
      },
      receiptSummary: this.receiptSummary({
        outcome: passed ? "verified" : "verification_failed",
        approvedInput: context.approvedInput,
        effectOutput: context.effectOutput,
        readbackOutput: context.readbackOutput
      })
    };
  }

  receiptSummary(context: ProviderReceiptContext): string {
    if (context.outcome === "verified") return "Calendar event created and independently read back";
    if (context.outcome === "unknown") return "Calendar write outcome is unknown; Morph did not retry";
    if (context.outcome === "verification_failed") {
      return `Calendar write could not be verified${context.detail ? `: ${context.detail}` : ""}`;
    }
    return context.detail ?? "Calendar provider effect failed";
  }
}

export function assertConnectionBinding(
  connection: ConnectionBinding,
  capability: CapabilityExecutionBinding
): void {
  if (
    !connection ||
    !nonEmptyString(connection.connectionRef) ||
    !nonEmptyString(connection.targetAccountRef) ||
    !Array.isArray(connection.scopes) ||
    connection.scopes.some((scope) => !nonEmptyString(scope))
  ) {
    throw new RuntimeError(409, "ConnectionUnavailable", "Connection planning returned an incomplete binding");
  }
  const required = normalizedScopes(capability.definition.auth.requiredScopes);
  const bound = normalizedScopes(connection.scopes);
  if (required.length !== bound.length || required.some((scope, index) => scope !== bound[index])) {
    throw new RuntimeError(
      409,
      "ConnectionScopeMismatch",
      "Connection binding does not match the capability's exact required scopes"
    );
  }
}

export function capabilityExecutionBinding(
  definition: CapabilityDefinition,
  capabilityPackage: CapabilityPackage,
  release: CapabilityRelease
): CapabilityExecutionBinding {
  return { definition, package: capabilityPackage, release };
}

function normalizedScopes(scopes: readonly string[]): string[] {
  return [...new Set(scopes)].sort();
}

function projectDemoCalendarEvent(event: DemoCalendarEvent): Record<string, unknown> {
  return {
    id: event.id,
    title: event.title,
    start: event.start,
    end: event.end,
    ...(event.location ? { location: event.location } : {}),
    ...(event.notes ? { notes: event.notes } : {})
  };
}

function normalizeProvider(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
