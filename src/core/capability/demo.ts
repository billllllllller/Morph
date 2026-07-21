import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  CapabilitySource,
  RegistryEntry,
  ValidationAttestation
} from "../../shared/contracts.js";
import type { MorphDatabase } from "../storage/database.js";
import { redactSourceContentForStorage } from "./openapi.js";
import { CapabilityFactoryService } from "./service.js";

export const DEMO_CALENDAR_OPENAPI = `openapi: 3.0.3
info:
  title: Morph Demo Calendar API
  version: 1.0.0
  x-morph-provider: demo-calendar
servers:
  - url: https://calendar.demo.morph.local
security:
  - DemoCalendarOAuth:
      - calendar.events.read
paths:
  /calendars/{calendarId}/events:
    parameters:
      - name: calendarId
        in: path
        required: true
        schema:
          type: string
          default: primary
    get:
      operationId: calendar.list_events
      summary: List calendar events
      security:
        - DemoCalendarOAuth:
            - calendar.events.read
      responses:
        '200':
          description: Calendar events
          content:
            application/json:
              schema:
                type: object
                required: [events]
                properties:
                  events:
                    type: array
                    items:
                      $ref: '#/components/schemas/Event'
    post:
      operationId: calendar.create_event
      summary: Create calendar event
      description: Create a reversible event in the connected calendar.
      x-morph-risk: reversible_write
      x-morph-verification-capability: calendar.get_event
      security:
        - DemoCalendarOAuth:
            - calendar.events.write
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreateEventInput'
      responses:
        '201':
          description: Created event
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Event'
  /calendars/{calendarId}/events/{eventId}:
    parameters:
      - name: calendarId
        in: path
        required: true
        schema:
          type: string
          default: primary
      - name: eventId
        in: path
        required: true
        schema:
          type: string
    get:
      operationId: calendar.get_event
      summary: Get calendar event
      security:
        - DemoCalendarOAuth:
            - calendar.events.read
      responses:
        '200':
          description: Calendar event
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Event'
components:
  securitySchemes:
    DemoCalendarOAuth:
      type: oauth2
      x-morph-connection-type: demo-calendar
      flows:
        authorizationCode:
          authorizationUrl: https://calendar.demo.morph.local/oauth/authorize
          tokenUrl: https://calendar.demo.morph.local/oauth/token
          scopes:
            calendar.events.read: Read calendar events
            calendar.events.write: Create calendar events
  schemas:
    CreateEventInput:
      type: object
      additionalProperties: false
      required: [title, start, end]
      properties:
        title:
          type: string
          minLength: 1
        start:
          type: string
          format: date-time
        end:
          type: string
          format: date-time
        location:
          type: string
        notes:
          type: string
    Event:
      type: object
      additionalProperties: false
      required: [id, title, start, end]
      properties:
        id:
          type: string
        title:
          type: string
        start:
          type: string
          format: date-time
        end:
          type: string
          format: date-time
        location:
          type: string
        notes:
          type: string
`;

export const DEMO_TRIP_ESSENTIALS_OPENAPI = `openapi: 3.0.3
info:
  title: Morph Demo Trip Essentials API
  version: 1.0.0
  x-morph-provider: demo-trip
servers:
  - url: https://trip.demo.morph.local
security: []
paths:
  /weather/forecast:
    get:
      operationId: weather.get_forecast
      summary: Get destination weather forecast
      description: Read a deterministic daily forecast for the requested trip dates.
      parameters:
        - name: destination
          in: query
          required: true
          schema:
            type: string
            minLength: 1
        - name: startDate
          in: query
          required: true
          schema:
            type: string
            format: date
        - name: endDate
          in: query
          required: true
          schema:
            type: string
            format: date
      responses:
        '200':
          description: Forecast for the requested date range
          content:
            application/json:
              schema:
                type: object
                additionalProperties: false
                required: [destination, days]
                properties:
                  destination:
                    type: string
                  days:
                    type: array
                    items:
                      $ref: '#/components/schemas/ForecastDay'
  /places/search:
    get:
      operationId: places.search
      summary: Search places for a trip
      description: Find deterministic place candidates that match a destination and interests.
      parameters:
        - name: destination
          in: query
          required: true
          schema:
            type: string
            minLength: 1
        - name: interests
          in: query
          required: false
          schema:
            type: array
            items:
              type: string
          description: Interests such as food, neighborhoods, and views.
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 10
            default: 5
      responses:
        '200':
          description: Matching place candidates
          content:
            application/json:
              schema:
                type: object
                additionalProperties: false
                required: [items]
                properties:
                  items:
                    type: array
                    items:
                      $ref: '#/components/schemas/Place'
  /routes/estimate:
    get:
      operationId: routes.estimate
      summary: Estimate a route
      description: Estimate distance and travel time between two trip stops.
      parameters:
        - name: origin
          in: query
          required: true
          schema:
            type: string
            minLength: 1
        - name: destination
          in: query
          required: true
          schema:
            type: string
            minLength: 1
        - name: mode
          in: query
          required: false
          schema:
            type: string
            enum: [walking, transit, driving]
            default: walking
      responses:
        '200':
          description: Route estimate
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/RouteEstimate'
components:
  schemas:
    ForecastDay:
      type: object
      additionalProperties: false
      required: [date, conditions, highC, lowC]
      properties:
        date:
          type: string
          format: date
        conditions:
          type: string
        highC:
          type: number
        lowC:
          type: number
        precipitationChance:
          type: number
          minimum: 0
          maximum: 1
    Place:
      type: object
      additionalProperties: false
      required: [id, name, category, location, rating]
      properties:
        id:
          type: string
        name:
          type: string
        category:
          type: string
        location:
          type: string
        rating:
          type: number
          minimum: 0
          maximum: 5
        estimatedCost:
          type: number
          minimum: 0
    RouteEstimate:
      type: object
      additionalProperties: false
      required: [origin, destination, mode, distanceKm, durationMinutes]
      properties:
        origin:
          type: string
        destination:
          type: string
        mode:
          type: string
          enum: [walking, transit, driving]
        distanceKm:
          type: number
          minimum: 0
        durationMinutes:
          type: integer
          minimum: 0
`;

/**
 * A deliberately small projection of GitHub's public REST API. The HTTP paths,
 * query/path parameters, and official operation IDs mirror GitHub's OpenAPI
 * description; Morph semantic IDs keep the provider namespace explicit.
 */
export const DEMO_GITHUB_DISCOVERY_OPENAPI = `openapi: 3.0.3
info:
  title: GitHub Discovery API (Morph Demo Subset)
  version: 1.0.0
  x-morph-provider: github
externalDocs:
  description: GitHub REST API documentation
  url: https://docs.github.com/en/rest
servers:
  - url: https://api.github.com
security: []
paths:
  /search/repositories:
    get:
      operationId: search/repos
      x-morph-semantic-id: github.search_repositories
      summary: Search repositories
      description: Search public GitHub repositories and order the result by popularity or activity.
      parameters:
        - name: q
          in: query
          required: true
          schema:
            type: string
            minLength: 1
        - name: sort
          in: query
          required: false
          schema:
            type: string
            enum: [stars, forks, help-wanted-issues, updated]
        - name: order
          in: query
          required: false
          schema:
            type: string
            enum: [desc, asc]
            default: desc
        - name: per_page
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 100
            default: 10
      responses:
        '200':
          description: Repository search results
          content:
            application/json:
              schema:
                type: object
                additionalProperties: false
                required: [total_count, incomplete_results, items]
                properties:
                  total_count:
                    type: integer
                    minimum: 0
                  incomplete_results:
                    type: boolean
                  items:
                    type: array
                    items:
                      $ref: '#/components/schemas/RepositorySummary'
  /repos/{owner}/{repo}:
    get:
      operationId: repos/get
      x-morph-semantic-id: github.get_repository
      summary: Get a repository
      description: Read public metadata for one GitHub repository.
      parameters:
        - name: owner
          in: path
          required: true
          schema:
            type: string
            minLength: 1
        - name: repo
          in: path
          required: true
          schema:
            type: string
            minLength: 1
      responses:
        '200':
          description: Repository metadata
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Repository'
components:
  schemas:
    RepositoryOwner:
      type: object
      additionalProperties: false
      required: [login, html_url]
      properties:
        login:
          type: string
        html_url:
          type: string
          format: uri
    RepositorySummary:
      type: object
      additionalProperties: false
      required: [id, name, full_name, owner, html_url, stargazers_count, forks_count, open_issues_count, topics, updated_at, pushed_at]
      properties:
        id:
          type: integer
        name:
          type: string
        full_name:
          type: string
        owner:
          $ref: '#/components/schemas/RepositoryOwner'
        html_url:
          type: string
          format: uri
        description:
          type: string
          nullable: true
        language:
          type: string
          nullable: true
        stargazers_count:
          type: integer
          minimum: 0
        forks_count:
          type: integer
          minimum: 0
        open_issues_count:
          type: integer
          minimum: 0
        topics:
          type: array
          items:
            type: string
        updated_at:
          type: string
          format: date-time
        pushed_at:
          type: string
          format: date-time
    Repository:
      type: object
      additionalProperties: false
      required: [id, name, full_name, owner, html_url, stargazers_count, forks_count, open_issues_count, topics, updated_at, pushed_at, default_branch, archived, disabled]
      properties:
        id:
          type: integer
        name:
          type: string
        full_name:
          type: string
        owner:
          $ref: '#/components/schemas/RepositoryOwner'
        html_url:
          type: string
          format: uri
        description:
          type: string
          nullable: true
        language:
          type: string
          nullable: true
        stargazers_count:
          type: integer
          minimum: 0
        forks_count:
          type: integer
          minimum: 0
        open_issues_count:
          type: integer
          minimum: 0
        topics:
          type: array
          items:
            type: string
        updated_at:
          type: string
          format: date-time
        pushed_at:
          type: string
          format: date-time
        default_branch:
          type: string
        archived:
          type: boolean
        disabled:
          type: boolean
        subscribers_count:
          type: integer
          minimum: 0
        license:
          type: object
          nullable: true
          additionalProperties: false
          properties:
            key:
              type: string
            name:
              type: string
`;

export interface SeededDemoOpenApiCapabilities {
  source: CapabilitySource;
  definitions: CapabilityDefinition[];
  packages: CapabilityPackage[];
  attestations: ValidationAttestation[];
  releases: CapabilityRelease[];
  registry: RegistryEntry[];
}

export type SeededDemoCalendarCapabilities = SeededDemoOpenApiCapabilities;

export interface DemoOpenApiSeedInput {
  sourceName: string;
  rawContent: string;
  authorizationBasis: string;
}

export function seedDemoCalendarCapabilities(
  db: MorphDatabase,
  workspaceId = "demo"
): SeededDemoCalendarCapabilities {
  return seedDemoOpenApiCapabilities(
    db,
    {
      sourceName: "Morph Demo Calendar OpenAPI",
      rawContent: DEMO_CALENDAR_OPENAPI,
      authorizationBasis: "Morph-owned deterministic demo provider contract"
    },
    workspaceId
  );
}

export function seedDemoTripEssentialsCapabilities(
  db: MorphDatabase,
  workspaceId = "demo"
): SeededDemoOpenApiCapabilities {
  return seedDemoOpenApiCapabilities(
    db,
    {
      sourceName: "Morph Demo Trip Essentials OpenAPI",
      rawContent: DEMO_TRIP_ESSENTIALS_OPENAPI,
      authorizationBasis: "Morph-owned deterministic trip demo provider contract"
    },
    workspaceId
  );
}

export function seedDemoGitHubDiscoveryCapabilities(
  db: MorphDatabase,
  workspaceId = "demo"
): SeededDemoOpenApiCapabilities {
  return seedDemoOpenApiCapabilities(
    db,
    {
      sourceName: "GitHub Discovery OpenAPI (Morph Demo Subset)",
      rawContent: DEMO_GITHUB_DISCOVERY_OPENAPI,
      authorizationBasis: "Curated from GitHub's public REST OpenAPI description for public read-only demo endpoints"
    },
    workspaceId
  );
}

export function seedDemoOpenApiCapabilities(
  db: MorphDatabase,
  input: DemoOpenApiSeedInput,
  workspaceId = "demo"
): SeededDemoOpenApiCapabilities {
  const service = new CapabilityFactoryService(db);
  const storedRawContent = redactSourceContentForStorage(input.rawContent);
  let source = service
    .listSources(workspaceId)
    .find((item) => item.name === input.sourceName && item.rawContent === storedRawContent);
  if (!source) {
    source = service.createSource(
      {
        name: input.sourceName,
        sourceType: "openapi",
        rawContent: input.rawContent,
        authorizationBasis: input.authorizationBasis
      },
      workspaceId
    );
  }
  if (source.status === "draft") source = service.sanitizeSource(source.id, workspaceId);
  const generation = service.generateSource(source.id, workspaceId);
  const attestations: ValidationAttestation[] = [];
  const releases: CapabilityRelease[] = [];

  const orderedPackages = [...generation.packages].sort((left, right) => {
    const leftDefinition = generation.definitions.find((item) => item.id === left.definitionId);
    const rightDefinition = generation.definitions.find((item) => item.id === right.definitionId);
    const leftWrite = leftDefinition?.risk === "reversible_write" || leftDefinition?.risk === "irreversible_write";
    const rightWrite = rightDefinition?.risk === "reversible_write" || rightDefinition?.risk === "irreversible_write";
    return Number(leftWrite) - Number(rightWrite);
  });

  // Read implementations, including readback dependencies, are activated before writes.
  for (const capabilityPackage of orderedPackages) {
    let currentPackage = service.getPackage(capabilityPackage.id, workspaceId);
    let attestation: ValidationAttestation | undefined;
    if (currentPackage.status === "built") {
      const validation = service.validatePackage(currentPackage.id, workspaceId);
      if (validation.run.status !== "passed" || !validation.attestation) {
        throw new Error(`Demo capability package ${currentPackage.id} did not pass validation`);
      }
      attestation = validation.attestation;
      currentPackage = service.getPackage(currentPackage.id, workspaceId);
    } else {
      const existingRelease = service.listReleases(workspaceId).find((item) => item.packageId === currentPackage.id);
      if (existingRelease) attestation = service.getAttestation(existingRelease.attestationId, workspaceId);
      if (!attestation) {
        const validation = service.validatePackage(currentPackage.id, workspaceId);
        attestation = validation.attestation;
        currentPackage = service.getPackage(currentPackage.id, workspaceId);
      }
    }
    if (!attestation) throw new Error(`Demo capability package ${currentPackage.id} is missing an attestation`);
    attestations.push(attestation);

    const definition = generation.definitions.find((item) => item.id === currentPackage.definitionId);
    if (!definition) throw new Error(`Demo package ${currentPackage.id} has no definition`);
    service.publishDefinition(definition.id, workspaceId);
    service.publishPackage(currentPackage.id, workspaceId);

    let release = service
      .listReleases(workspaceId)
      .find((item) => item.packageId === currentPackage.id && item.status !== "disabled");
    if (!release) {
      release = service.createRelease(
        {
          definitionId: definition.id,
          packageId: currentPackage.id,
          attestationId: attestation.id
        },
        workspaceId
      );
    }
    if (release.status !== "active") release = service.activateRelease(release.id, workspaceId);
    for (const superseded of service.listReleases(workspaceId)) {
      if (superseded.id === release.id || superseded.status !== "active") continue;
      const supersededDefinition = service.getDefinition(superseded.definitionId, workspaceId);
      if (supersededDefinition.semanticId === definition.semanticId) {
        service.disableRelease(superseded.id, workspaceId);
      }
    }
    releases.push(release);
  }

  return {
    source: service.getSource(source.id, workspaceId),
    definitions: generation.definitions.map((item) => service.getDefinition(item.id, workspaceId)),
    packages: generation.packages.map((item) => service.getPackage(item.id, workspaceId)),
    attestations,
    releases,
    registry: service.listRegistry(workspaceId)
  };
}
