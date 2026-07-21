import type { MorphDatabase } from "../storage/database.js";
import { createId } from "../lib/ids.js";
import { RuntimeError, UnknownProviderOutcomeError } from "./errors.js";
import type { DemoCalendarEvent } from "./types.js";

export interface CreateDemoCalendarEventInput {
  calendarId?: string;
  title: string;
  start: string;
  end: string;
  location?: string;
  notes?: string;
  simulateUnknownAfterCreate?: boolean;
}

interface CalendarIdempotencyRecord {
  id: string;
  eventId: string;
  createdAt: string;
}

export class DemoCalendarProvider {
  constructor(
    private readonly db: MorphDatabase,
    private readonly now: () => Date = () => new Date()
  ) {}

  createEvent(input: CreateDemoCalendarEventInput, idempotencyKey: string): DemoCalendarEvent {
    this.validateCreateInput(input);

    const existing = this.db.get<CalendarIdempotencyRecord>("demo_calendar_idempotency", idempotencyKey);
    if (existing) {
      const event = this.getEvent(existing.data.eventId);
      if (!event) {
        throw new RuntimeError(500, "CalendarStateCorrupt", "Calendar idempotency record points to a missing event");
      }
      return event;
    }

    const now = this.now().toISOString();
    const event: DemoCalendarEvent = {
      id: createId("cal_evt"),
      calendarId: input.calendarId ?? "demo-calendar:primary",
      title: input.title,
      start: input.start,
      end: input.end,
      ...(input.location ? { location: input.location } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
      createdAt: now,
      updatedAt: now
    };

    this.db.transaction(() => {
      this.db.put("demo_calendar_event", event.id, event, { status: "active" });
      const idempotency: CalendarIdempotencyRecord = { id: idempotencyKey, eventId: event.id, createdAt: now };
      this.db.put("demo_calendar_idempotency", idempotencyKey, idempotency, { status: "active" });
    });

    if (input.simulateUnknownAfterCreate) {
      throw new UnknownProviderOutcomeError(
        "The calendar effect may have completed, but the provider response was lost",
        event.id
      );
    }

    return event;
  }

  getEvent(eventId: string, calendarId?: string): DemoCalendarEvent | undefined {
    const event = this.db.get<DemoCalendarEvent>("demo_calendar_event", eventId)?.data;
    return event && (!calendarId || event.calendarId === calendarId) ? event : undefined;
  }

  listEvents(calendarId?: string): DemoCalendarEvent[] {
    return this.db
      .list<DemoCalendarEvent>("demo_calendar_event")
      .map((entity) => entity.data)
      .filter((event) => !calendarId || event.calendarId === calendarId)
      .sort((left, right) => left.start.localeCompare(right.start));
  }

  private validateCreateInput(input: CreateDemoCalendarEventInput): void {
    if (!input.title || !input.start || !input.end) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar event requires title, start, and end");
    }
    if (Number.isNaN(Date.parse(input.start)) || Number.isNaN(Date.parse(input.end))) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar event start and end must be valid dates");
    }
    if (Date.parse(input.end) <= Date.parse(input.start)) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar event end must be after start");
    }
  }
}
