import { parse as parseYaml } from "yaml";
import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilitySource,
  RiskClass
} from "../../shared/contracts.js";
import { sha256 } from "../lib/hash.js";
import { CapabilityFactoryError } from "./errors.js";

type JsonRecord = Record<string, unknown>;

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"] as const;
const SECRET_KEY_PATTERN = /^(authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|x[-_]?api[-_]?key|x[-_]?auth[-_]?token|api[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|password|passwd|secret)$/i;
const SECRET_QUERY_PARAMETER_PATTERN = /^(api[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|password|passwd)$/i;
const SECRET_QUERY_ASSIGNMENT_PATTERN = /(^|[?&;])((?:api[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|password|passwd))(\s*=\s*)([^&#;\s]*)/gi;
const SECRET_LINE_PATTERN = /^(\s*["']?(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|x[-_]?api[-_]?key|x[-_]?auth[-_]?token|api[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|password|passwd|secret)["']?\s*[:=]\s*)([^\r\n]+)/gim;
const BEARER_PATTERN = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\-/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const SEMANTIC_ID_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const REDACTED_SECRET = "[REDACTED]";

export interface GeneratedCapabilityArtifacts {
  definitions: CapabilityDefinition[];
  packages: CapabilityPackage[];
}

interface OperationDescriptor {
  method: string;
  path: string;
  pathItem: JsonRecord;
  operation: JsonRecord;
  semanticId: string;
}

export function parseOpenApiDocument(content: string): JsonRecord {
  let parsed: unknown;
  try {
    parsed = parseYaml(content);
  } catch (error) {
    throw new CapabilityFactoryError(422, "OPENAPI_PARSE_FAILED", "The OpenAPI source is not valid JSON or YAML", {
      cause: error instanceof Error ? error.message : String(error)
    });
  }

  if (!isRecord(parsed)) {
    throw new CapabilityFactoryError(422, "OPENAPI_DOCUMENT_INVALID", "The OpenAPI document must be an object");
  }
  if (typeof parsed.openapi !== "string" || !parsed.openapi.startsWith("3.")) {
    throw new CapabilityFactoryError(
      422,
      "OPENAPI_VERSION_UNSUPPORTED",
      "Morph V1 accepts OpenAPI 3.x documents"
    );
  }
  if (!isRecord(parsed.info) || typeof parsed.info.title !== "string" || !parsed.info.title.trim()) {
    throw new CapabilityFactoryError(422, "OPENAPI_INFO_INVALID", "OpenAPI info.title is required");
  }
  if (!isRecord(parsed.paths) || Object.keys(parsed.paths).length === 0) {
    throw new CapabilityFactoryError(422, "OPENAPI_PATHS_EMPTY", "OpenAPI paths must contain at least one operation");
  }
  return parsed;
}

export function sanitizeSourceContent(source: CapabilitySource): string {
  if (source.sourceType === "openapi") {
    const document = parseOpenApiDocument(source.rawContent);
    return JSON.stringify(redactSecrets(document), null, 2);
  }

  try {
    const parsed = parseYaml(source.rawContent) as unknown;
    if (parsed && typeof parsed === "object") return JSON.stringify(redactSecrets(parsed), null, 2);
  } catch {
    // Non-structured manual sources are still scrubbed below.
  }
  return redactSecretStrings(source.rawContent);
}

/** Redact credentials before a source ever crosses the persistence boundary. */
export function redactSourceContentForStorage(rawContent: string): string {
  try {
    const parsed = parseYaml(rawContent) as unknown;
    if (parsed && typeof parsed === "object") return JSON.stringify(redactSecrets(parsed), null, 2);
  } catch {
    // Preserve malformed draft structure while applying conservative string redaction.
  }
  return redactSecretStrings(rawContent);
}

export function generateFromOpenApi(source: CapabilitySource): GeneratedCapabilityArtifacts {
  if (source.sourceType !== "openapi") {
    throw new CapabilityFactoryError(
      422,
      "SOURCE_TYPE_NOT_GENERATABLE",
      `Morph V1 deterministic generation supports OpenAPI sources, not ${source.sourceType}`
    );
  }
  if (!source.sanitizedContent.trim()) {
    throw new CapabilityFactoryError(409, "SOURCE_NOT_SANITIZED", "Sanitize the source before generation");
  }

  const document = parseOpenApiDocument(source.sanitizedContent);
  const provider = providerSlug(document);
  const operations = collectOperations(document, provider);
  if (operations.length === 0) {
    throw new CapabilityFactoryError(422, "OPENAPI_OPERATIONS_EMPTY", "No supported HTTP operations were found");
  }

  const duplicate = firstDuplicate(operations.map((operation) => operation.semanticId));
  if (duplicate) {
    throw new CapabilityFactoryError(
      422,
      "CAPABILITY_SEMANTIC_ID_DUPLICATE",
      `Multiple operations compile to ${duplicate}; give each operation a unique operationId or x-morph-semantic-id`
    );
  }

  const availableSemanticIds = new Set(operations.map((operation) => operation.semanticId));
  const definitions: CapabilityDefinition[] = [];
  const packages: CapabilityPackage[] = [];

  for (const descriptor of operations) {
    const risk = inferRisk(descriptor.method, descriptor.operation);
    const version = readString(descriptor.operation["x-morph-contract-version"]) ?? "1.0.0";
    const definitionId = deterministicId("capdef", source.id, descriptor.semanticId, version);
    const inputSchema = compileInputSchema(document, descriptor.pathItem, descriptor.operation);
    const output = compileOutputSchema(document, descriptor.operation);
    const auth = compileAuth(document, descriptor.operation, provider);
    const verification = compileVerification(descriptor.semanticId, risk, descriptor.operation, availableSemanticIds);

    if (!isSemver(version)) {
      throw new CapabilityFactoryError(
        422,
        "CAPABILITY_VERSION_INVALID",
        `${descriptor.semanticId} has invalid x-morph-contract-version ${version}`
      );
    }

    const contract = {
      semanticId: descriptor.semanticId,
      version,
      name: readString(descriptor.operation.summary) ?? titleCase(descriptor.semanticId.split(".").at(-1) ?? descriptor.semanticId),
      description:
        readString(descriptor.operation.description) ??
        readString(descriptor.operation.summary) ??
        `${descriptor.method.toUpperCase()} ${descriptor.path}`,
      inputSchema,
      outputSchema: output.schema,
      risk,
      approvalPolicy: risk === "read" || risk === "local_transform" ? "none" : "preview_and_confirm",
      auth,
      verification,
      sourceId: source.id
    } satisfies Omit<CapabilityDefinition, "id" | "status" | "contractHash">;

    const definition: CapabilityDefinition = {
      id: definitionId,
      ...contract,
      status: "candidate",
      contractHash: sha256(contract)
    };

    const operationParameters = collectParameters(document, descriptor.pathItem, descriptor.operation).map((parameter) => ({
      name: readString(parameter.name),
      in: readString(parameter.in),
      required: parameter.required === true
    }));
    const implementation = {
      id: deterministicId("impl", provider, descriptor.semanticId),
      kind: "official_api" as const,
      entry: `${descriptor.method.toUpperCase()} ${descriptor.path}`,
      retryClass: risk === "read" ? ("transient_read_only" as const) : ("never" as const),
      maxAttempts: risk === "read" ? 3 : 1
    };
    const fixtures: Record<string, unknown> = {
      operation: {
        method: descriptor.method.toUpperCase(),
        path: descriptor.path,
        operationId: readString(descriptor.operation.operationId),
        serverUrl: firstServerUrl(document),
        parameters: operationParameters,
        successStatus: output.status
      },
      exampleInput: exampleFromSchema(inputSchema),
      exampleOutput: exampleFromSchema(output.schema)
    };
    const packageCore = {
      version: "0.1.0",
      definitionId,
      provider,
      implementation,
      fixtures
    };
    const capabilityPackage: CapabilityPackage = {
      id: deterministicId("cappkg", source.id, descriptor.semanticId, "0.1.0"),
      ...packageCore,
      packageDigest: sha256(packageCore),
      status: "built"
    };

    definitions.push(definition);
    packages.push(capabilityPackage);
  }

  return { definitions, packages };
}

export function capabilityPackageDigest(capabilityPackage: CapabilityPackage): string {
  return sha256({
    version: capabilityPackage.version,
    definitionId: capabilityPackage.definitionId,
    provider: capabilityPackage.provider,
    implementation: capabilityPackage.implementation,
    fixtures: capabilityPackage.fixtures
  });
}

export function schemaValidationIssues(schema: Record<string, unknown>, label: string): string[] {
  const issues: string[] = [];
  validateSchemaNode(schema, label, issues, new Set());
  return issues;
}

export function containsRawSecret(value: unknown, parentKey = ""): boolean {
  if (typeof value === "string") {
    if (isRedactedSecret(value)) return false;
    if (SECRET_KEY_PATTERN.test(parentKey)) return true;
    return /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\-/]+=*/i.test(value) ||
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/.test(value) ||
      containsUnredactedQueryAssignment(value) ||
      containsUnredactedSensitiveLine(value) ||
      containsRawSecretInEmbeddedJson(value);
  }
  if (Array.isArray(value)) return value.some((item) => containsRawSecret(item, parentKey));
  if (!isRecord(value)) return false;

  const tupleName = readString(value.name);
  const tupleContainsSecret = tupleName !== undefined &&
    (isSecretName(tupleName) || isHarCookieCollection(parentKey));

  return Object.entries(value).some(([key, item]) => {
    if (tupleContainsSecret && isSecretTupleValueKey(key) && item != null) {
      return typeof item !== "string" || !isRedactedSecret(item);
    }
    if (SECRET_KEY_PATTERN.test(key) && (typeof item === "string" || typeof item === "number" || typeof item === "boolean")) {
      return typeof item !== "string" || !isRedactedSecret(item);
    }
    return containsRawSecret(item, key);
  });
}

function collectOperations(document: JsonRecord, provider: string): OperationDescriptor[] {
  const paths = document.paths as JsonRecord;
  const descriptors: OperationDescriptor[] = [];

  for (const path of Object.keys(paths).sort()) {
    const pathItem = paths[path];
    if (!isRecord(pathItem)) continue;
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!isRecord(operation)) continue;
      descriptors.push({
        method,
        path,
        pathItem,
        operation,
        semanticId: semanticIdFor(operation, method, path, provider)
      });
    }
  }
  return descriptors;
}

function compileInputSchema(document: JsonRecord, pathItem: JsonRecord, operation: JsonRecord): JsonRecord {
  const properties: JsonRecord = {};
  const required = new Set<string>();

  for (const rawParameter of collectParameters(document, pathItem, operation)) {
    const name = readString(rawParameter.name);
    if (!name) continue;
    const schema = isRecord(rawParameter.schema)
      ? resolveSchema(document, rawParameter.schema)
      : ({ type: "string" } satisfies JsonRecord);
    properties[name] = schema;
    // A provider path/query parameter with a stable default is materialized by the
    // adapter, so it does not need to burden the semantic capability contract.
    if (rawParameter.required === true && schema.default === undefined) required.add(name);
  }

  const requestBody = resolveMaybeRef(document, operation.requestBody);
  if (requestBody) {
    const bodySchema = schemaFromContent(document, requestBody.content);
    if (bodySchema) {
      if (bodySchema.type === "object" && isRecord(bodySchema.properties)) {
        for (const [name, schema] of Object.entries(bodySchema.properties)) properties[name] = schema;
        for (const name of readStringArray(bodySchema.required)) required.add(name);
      } else {
        properties.body = bodySchema;
        if (requestBody.required === true) required.add("body");
      }
    }
  }

  const schema: JsonRecord = { type: "object", additionalProperties: false, properties };
  if (required.size > 0) schema.required = [...required].sort();
  return schema;
}

function compileOutputSchema(
  document: JsonRecord,
  operation: JsonRecord
): { status: string; schema: JsonRecord } {
  const responses = isRecord(operation.responses) ? operation.responses : {};
  const statuses = Object.keys(responses).sort((left, right) => Number.parseInt(left) - Number.parseInt(right));
  const successStatus = statuses.find((status) => /^2\d\d$/.test(status)) ?? (responses.default ? "default" : undefined);
  if (!successStatus) return { status: "unknown", schema: { type: "object", additionalProperties: true } };
  const response = resolveMaybeRef(document, responses[successStatus]);
  const responseSchema = response ? schemaFromContent(document, response.content) : undefined;
  return {
    status: successStatus,
    schema: responseSchema ?? { type: "object", additionalProperties: true }
  };
}

function compileAuth(
  document: JsonRecord,
  operation: JsonRecord,
  provider: string
): CapabilityDefinition["auth"] {
  const security = Array.isArray(operation.security)
    ? operation.security
    : Array.isArray(document.security)
      ? document.security
      : [];
  if (security.length === 0) return { connectionType: "none", requiredScopes: [] };

  const first = security.find(isRecord);
  if (!first) return { connectionType: "none", requiredScopes: [] };
  const schemeName = Object.keys(first).sort()[0];
  if (!schemeName) return { connectionType: "none", requiredScopes: [] };
  const scopes = readStringArray(first[schemeName]);
  const schemes = readPath(document, ["components", "securitySchemes"]);
  const scheme = isRecord(schemes) ? resolveMaybeRef(document, schemes[schemeName]) : undefined;
  const connectionType = readString(scheme?.["x-morph-connection-type"]) ?? provider;
  return { connectionType, requiredScopes: scopes.sort() };
}

function compileVerification(
  semanticId: string,
  risk: RiskClass,
  operation: JsonRecord,
  availableSemanticIds: Set<string>
): CapabilityDefinition["verification"] {
  if (risk === "read" || risk === "local_transform") return { strategy: "response_schema" };

  const explicit = readString(operation["x-morph-verification-capability"]);
  if (explicit) return { strategy: "read_after_write", capabilityRef: explicit };

  const [namespace, action = ""] = semanticId.split(".", 2);
  const inferredAction = action
    .replace(/^(create|update|upsert|delete|remove|cancel)_/, "get_")
    .replace(/^set_/, "get_");
  const inferred = `${namespace}.${inferredAction}`;
  return availableSemanticIds.has(inferred)
    ? { strategy: "read_after_write", capabilityRef: inferred }
    : { strategy: "provider_acknowledgement" };
}

function collectParameters(document: JsonRecord, pathItem: JsonRecord, operation: JsonRecord): JsonRecord[] {
  const combined = [
    ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
    ...(Array.isArray(operation.parameters) ? operation.parameters : [])
  ];
  const byKey = new Map<string, JsonRecord>();
  for (const item of combined) {
    const parameter = resolveMaybeRef(document, item);
    if (!parameter) continue;
    const key = `${readString(parameter.in) ?? "unknown"}:${readString(parameter.name) ?? byKey.size}`;
    byKey.set(key, parameter);
  }
  return [...byKey.values()];
}

function schemaFromContent(document: JsonRecord, rawContent: unknown): JsonRecord | undefined {
  if (!isRecord(rawContent)) return undefined;
  const media = isRecord(rawContent["application/json"])
    ? rawContent["application/json"]
    : Object.keys(rawContent)
        .sort()
        .map((key) => rawContent[key])
        .find(isRecord);
  if (!media || !isRecord(media.schema)) return undefined;
  return resolveSchema(document, media.schema);
}

function resolveSchema(document: JsonRecord, schema: JsonRecord, seen = new Set<string>()): JsonRecord {
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/")) {
    if (seen.has(schema.$ref)) return { $ref: schema.$ref };
    const target = readJsonPointer(document, schema.$ref);
    if (isRecord(target)) return resolveSchema(document, target, new Set([...seen, schema.$ref]));
  }
  const result: JsonRecord = {};
  for (const [key, value] of Object.entries(schema)) {
    if (Array.isArray(value)) {
      result[key] = value.map((item) => (isRecord(item) ? resolveSchema(document, item, new Set(seen)) : item));
    } else if (isRecord(value)) {
      if (key === "properties") {
        result[key] = Object.fromEntries(
          Object.entries(value).map(([property, child]) => [
            property,
            isRecord(child) ? resolveSchema(document, child, new Set(seen)) : child
          ])
        );
      } else {
        result[key] = resolveSchema(document, value, new Set(seen));
      }
    } else {
      result[key] = value;
    }
  }
  return result;
}

function resolveMaybeRef(document: JsonRecord, value: unknown): JsonRecord | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.$ref !== "string" || !value.$ref.startsWith("#/")) return value;
  const resolved = readJsonPointer(document, value.$ref);
  return isRecord(resolved) ? resolved : undefined;
}

function inferRisk(method: string, operation: JsonRecord): RiskClass {
  const explicit = operation["x-morph-risk"];
  if (
    explicit === "read" ||
    explicit === "local_transform" ||
    explicit === "reversible_write" ||
    explicit === "irreversible_write"
  ) {
    return explicit;
  }
  if (method === "get" || method === "head" || method === "options") return "read";
  const intent = `${readString(operation.operationId) ?? ""} ${readString(operation.summary) ?? ""}`.toLowerCase();
  if (method === "delete" || /\b(delete|remove|cancel|revoke|purge)\b/.test(intent)) return "irreversible_write";
  return "reversible_write";
}

function semanticIdFor(operation: JsonRecord, method: string, path: string, provider: string): string {
  const explicit = readString(operation["x-morph-semantic-id"]);
  const operationId = readString(operation.operationId);
  let semanticId = normalizeSemanticId(explicit ?? operationId ?? `${method}_${path}`);
  if (!semanticId.includes(".")) semanticId = `${provider}.${semanticId}`;
  if (!SEMANTIC_ID_PATTERN.test(semanticId)) {
    throw new CapabilityFactoryError(
      422,
      "CAPABILITY_SEMANTIC_ID_INVALID",
      `Operation ${method.toUpperCase()} ${path} compiled to invalid semantic ID ${semanticId}`
    );
  }
  return semanticId;
}

function normalizeSemanticId(value: string): string {
  return value
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[:/]+/g, ".")
    .replace(/[\s-]+/g, "_")
    .replace(/[^A-Za-z0-9_.]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/\.+/g, ".")
    .replace(/^\.|\.$/g, "")
    .toLowerCase();
}

function providerSlug(document: JsonRecord): string {
  const info = document.info as JsonRecord;
  const explicit = readString(info["x-morph-provider"]);
  const title = explicit ?? readString(info.title) ?? "provider";
  return title
    .replace(/\b(api|openapi|service)\b/gi, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase() || "provider";
}

function firstServerUrl(document: JsonRecord): string | undefined {
  if (!Array.isArray(document.servers)) return undefined;
  const first = document.servers.find(isRecord);
  return first ? readString(first.url) : undefined;
}

function exampleFromSchema(schema: JsonRecord): unknown {
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (schema.type === "object" && isRecord(schema.properties)) {
    const required = new Set(readStringArray(schema.required));
    return Object.fromEntries(
      Object.entries(schema.properties)
        .filter(([name, child]) => required.has(name) || (isRecord(child) && (child.example !== undefined || child.default !== undefined)))
        .map(([name, child]) => [name, isRecord(child) ? exampleFromSchema(child) : null])
    );
  }
  if (schema.type === "array" && isRecord(schema.items)) return [exampleFromSchema(schema.items)];
  if (schema.type === "string") {
    if (schema.format === "date-time") return "2026-08-01T09:00:00Z";
    if (schema.format === "date") return "2026-08-01";
    return "example";
  }
  if (schema.type === "integer" || schema.type === "number") return 1;
  if (schema.type === "boolean") return true;
  return {};
}

function validateSchemaNode(schema: JsonRecord, path: string, issues: string[], seen: Set<JsonRecord>): void {
  if (seen.has(schema)) return;
  seen.add(schema);
  const allowedTypes = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
  if (schema.type !== undefined && (typeof schema.type !== "string" || !allowedTypes.has(schema.type))) {
    issues.push(`${path}.type must be a supported JSON Schema type`);
  }
  if (schema.$ref !== undefined && typeof schema.$ref !== "string") issues.push(`${path}.$ref must be a string`);
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((item) => typeof item !== "string")) {
      issues.push(`${path}.required must be an array of property names`);
    }
  }
  if (schema.properties !== undefined) {
    if (!isRecord(schema.properties)) {
      issues.push(`${path}.properties must be an object`);
    } else {
      const properties = schema.properties;
      for (const requiredName of readStringArray(schema.required)) {
        if (!(requiredName in properties)) issues.push(`${path}.required references missing property ${requiredName}`);
      }
      for (const [name, child] of Object.entries(properties)) {
        if (!isRecord(child)) issues.push(`${path}.properties.${name} must be a schema object`);
        else validateSchemaNode(child, `${path}.properties.${name}`, issues, seen);
      }
    }
  }
  if (schema.items !== undefined) {
    if (!isRecord(schema.items)) issues.push(`${path}.items must be a schema object`);
    else validateSchemaNode(schema.items, `${path}.items`, issues, seen);
  }
}

function redactSecrets(value: unknown, parentKey = ""): unknown {
  if (typeof value === "string") {
    if (SECRET_KEY_PATTERN.test(parentKey) || looksLikeSecret(value)) return REDACTED_SECRET;
    const embedded = redactEmbeddedJson(value);
    return redactSecretStrings(embedded ?? value);
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, parentKey));
  if (!isRecord(value)) return value;

  // HAR represents headers, cookies, query parameters, and form parameters as
  // `{ name, value }` tuples. The field name carries the sensitivity, not the
  // literal object key `value`, so it needs contextual handling.
  const tupleName = readString(value.name);
  const tupleContainsSecret = tupleName !== undefined &&
    (isSecretName(tupleName) || isHarCookieCollection(parentKey));

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (tupleContainsSecret && isSecretTupleValueKey(key) && item != null) {
        return [key, REDACTED_SECRET];
      }
      if (SECRET_KEY_PATTERN.test(key) &&
        (typeof item === "string" || typeof item === "number" || typeof item === "boolean")) {
        return [key, REDACTED_SECRET];
      }
      return [key, redactSecrets(item, key)];
    })
  );
}

function looksLikeSecret(value: string): boolean {
  return /^(?:Bearer|Basic)\s+[A-Za-z0-9._~+\-/]+=*$/i.test(value) ||
    /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(value);
}

function redactSecretStrings(value: string): string {
  return value
    .replace(BEARER_PATTERN, REDACTED_SECRET)
    .replace(JWT_PATTERN, REDACTED_SECRET)
    .replace(
      SECRET_QUERY_ASSIGNMENT_PATTERN,
      (_match, boundary: string, name: string, equals: string) => `${boundary}${name}${equals}${REDACTED_SECRET}`
    )
    .replace(SECRET_LINE_PATTERN, `$1${REDACTED_SECRET}`);
}

function isSecretName(value: string): boolean {
  const name = decodeURIComponentSafely(value.trim());
  return SECRET_KEY_PATTERN.test(name) || SECRET_QUERY_PARAMETER_PATTERN.test(name);
}

function isSecretTupleValueKey(key: string): boolean {
  return /^(value|default|example)$/i.test(key);
}

function isHarCookieCollection(parentKey: string): boolean {
  return /^(request[-_]?cookies|response[-_]?cookies|cookies)$/i.test(parentKey);
}

function redactEmbeddedJson(value: string): string | undefined {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    return JSON.stringify(redactSecrets(parsed));
  } catch {
    return undefined;
  }
}

function containsRawSecretInEmbeddedJson(value: string): boolean {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return false;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed != null && typeof parsed === "object" && containsRawSecret(parsed);
  } catch {
    return false;
  }
}

function containsUnredactedQueryAssignment(value: string): boolean {
  SECRET_QUERY_ASSIGNMENT_PATTERN.lastIndex = 0;
  for (let match = SECRET_QUERY_ASSIGNMENT_PATTERN.exec(value); match; match = SECRET_QUERY_ASSIGNMENT_PATTERN.exec(value)) {
    if (!isRedactedSecret(match[4] ?? "")) return true;
  }
  return false;
}

function containsUnredactedSensitiveLine(value: string): boolean {
  SECRET_LINE_PATTERN.lastIndex = 0;
  for (let match = SECRET_LINE_PATTERN.exec(value); match; match = SECRET_LINE_PATTERN.exec(value)) {
    if (!isRedactedSecret(match[2] ?? "")) return true;
  }
  return false;
}

function isRedactedSecret(value: string): boolean {
  const normalized = value.trim().replace(/,$/, "").trim();
  const unquoted = normalized.replace(/^(["'])(.*)\1$/, "$2");
  return unquoted === REDACTED_SECRET || decodeURIComponentSafely(unquoted) === REDACTED_SECRET;
}

function decodeURIComponentSafely(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function readJsonPointer(root: JsonRecord, pointer: string): unknown {
  if (!pointer.startsWith("#/")) return undefined;
  return pointer
    .slice(2)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce<unknown>((current, part) => (isRecord(current) ? current[part] : undefined), root);
}

function readPath(root: JsonRecord, path: string[]): unknown {
  return path.reduce<unknown>((current, key) => (isRecord(current) ? current[key] : undefined), root);
}

function deterministicId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${sha256(parts).slice("sha256:".length, "sha256:".length + 20)}`;
}

function firstDuplicate(values: string[]): string | undefined {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSemver(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

function titleCase(value: string): string {
  return value
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}
