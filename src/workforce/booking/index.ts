import { z } from "zod";
import { ApiError } from "../errors";
import { SyntheticCalendar } from "./synthetic";

const reference = z.string().min(1).max(100).regex(/^[a-zA-Z0-9:_-]+$/);
export const slotSchema = z.strictObject({
  start: z.iso.datetime().max(32)
    .regex(/T\d{2}:(00|30):00(?:\.0+)?Z$/, "Expected a UTC half-hour boundary")
    .refine((start) => Date.parse(start) > Date.now(), "Expected a future time"),
});
export const bookingSchema = z.strictObject({
  slotId: z.uuid(),
  leadId: z.uuid(),
  key: reference,
});

export type SlotInput = z.infer<typeof slotSchema>;
export type BookingInput = z.infer<typeof bookingSchema>;
export type Slot = { id: string; start: string; end: string; simulated: true };
export type Appointment = Slot & { slotId: string; leadId: string };

/** Adapters must atomically recheck inventory and replay a reservation by tenant and key. */
export interface CalendarAdapter {
  addSlot(org: string, input: SlotInput): Promise<Slot>;
  availability(org: string): Promise<Slot[]>;
  book(org: string, input: BookingInput): Promise<Appointment>;
  list(org: string): Promise<Appointment[]>;
}

export class BookingService {
  constructor(private readonly calendar: CalendarAdapter = new SyntheticCalendar()) {}

  private async run<T>(org: string, action: () => Promise<T>): Promise<T> {
    if (!reference.safeParse(org).success) {
      throw new ApiError(403, "INVALID_TENANT", "A valid organization is required");
    }
    try {
      return await action();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // A timeout can happen after a successful write. Never report it as confirmed.
      throw new ApiError(503, "CALENDAR_UNAVAILABLE", "Calendar unavailable. Retry with the same request.");
    }
  }

  addSlot(org: string, input: SlotInput) {
    return this.run(org, () => {
      const parsed = slotSchema.safeParse(input);
      if (!parsed.success) throw new ApiError(400, "INVALID_SLOT", "Expected a future UTC half-hour slot");
      return this.calendar.addSlot(org, parsed.data);
    });
  }

  availability(org: string) {
    return this.run(org, () => this.calendar.availability(org));
  }

  book(org: string, input: BookingInput) {
    return this.run(org, () => {
      const parsed = bookingSchema.safeParse(input);
      if (!parsed.success) throw new ApiError(400, "INVALID_BOOKING", "Invalid booking request");
      return this.calendar.book(org, parsed.data);
    });
  }

  list(org: string) {
    return this.run(org, () => this.calendar.list(org));
  }
}
