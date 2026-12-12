import { randomUUID } from "node:crypto";
import mongoose, { Schema, model, type InferSchemaType } from "mongoose";
import { ApiError } from "../errors";
import type { Appointment, BookingInput, CalendarAdapter, Slot, SlotInput } from "./index";

const reservation = new Schema({
  id: { type: String, required: true },
  leadId: { type: String, required: true },
  key: { type: String, required: true },
}, { _id: false, id: false });

const inventory = new Schema({
  _id: { type: String, default: () => randomUUID() },
  organizationId: { type: String, required: true, immutable: true },
  start: { type: Date, required: true, immutable: true },
  reservation: { type: reservation, default: undefined },
}, { timestamps: true });

// All durations are fixed at 30 minutes on the same UTC grid.
inventory.index({ organizationId: 1, start: 1 }, { unique: true });
inventory.index({ organizationId: 1, "reservation.key": 1 }, {
  unique: true, partialFilterExpression: { "reservation.key": { $exists: true } },
});
inventory.index({ organizationId: 1, updatedAt: -1, _id: -1 }, {
  partialFilterExpression: { "reservation.key": { $exists: true } },
});

const Inventory = model("SyntheticCalendarSlot", inventory);
type Entry = InferSchemaType<typeof inventory>;

function view({ _id: id, start }: Entry): Slot {
  const end = new Date(start.getTime() + 30 * 60_000);
  return { id, start: start.toISOString(), end: end.toISOString(), simulated: true };
}

function appointment(entry: Entry): Appointment {
  if (!entry.reservation) throw new Error("Missing reservation");
  const { id, leadId } = entry.reservation;
  return { ...view(entry), id, slotId: entry._id, leadId };
}

function replay(entry: Entry, input: BookingInput) {
  if (entry._id !== input.slotId || entry.reservation?.leadId !== input.leadId) {
    throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This key belongs to another booking request");
  }
  return appointment(entry);
}

function duplicate(error: unknown) {
  return error instanceof mongoose.mongo.MongoServerError && error.code === 11000;
}

export async function upcomingSyntheticAppointments(organizationId: string, now: Date) {
  const slots = await Inventory.find({
    organizationId, start: { $gt: now }, "reservation.key": { $exists: true },
  }).sort({ start: 1 }).limit(5).maxTimeMS(2000).lean();
  return slots.map(appointment);
}

export class SyntheticCalendar implements CalendarAdapter {
  async addSlot(organizationId: string, { start }: SlotInput) {
    try {
      return view(await Inventory.create({ organizationId, start: new Date(start) }));
    } catch (error) {
      if (!duplicate(error)) throw error;
      throw new ApiError(409, "SLOT_EXISTS", "This slot already exists");
    }
  }

  async availability(organizationId: string) {
    const slots = await Inventory.find({
      organizationId, start: { $gt: new Date() }, reservation: { $exists: false },
    }).sort({ start: 1 }).limit(100).lean();
    return slots.map(view);
  }

  async book(organizationId: string, input: BookingInput) {
    const byKey = { organizationId, "reservation.key": input.key };
    const slot = { organizationId, _id: input.slotId };
    try {
      return await mongoose.connection.transaction(async (session) => {
        const existing = await Inventory.findOne(byKey).session(session).lean();
        if (existing) return replay(existing, input);

        // No network side effects in this retryable transaction.
        const booked = await Inventory.findOneAndUpdate(
          { ...slot, start: { $gt: new Date() }, reservation: { $exists: false } },
          { $set: { reservation: { id: randomUUID(), leadId: input.leadId, key: input.key } } },
          { session, returnDocument: "after", runValidators: true },
        ).lean();
        if (booked) return appointment(booked);
        if (!await Inventory.exists(slot).session(session)) {
          throw new ApiError(404, "SLOT_NOT_FOUND", "Slot not found");
        }
        throw new ApiError(409, "SLOT_UNAVAILABLE", "This slot is no longer available");
      });
    } catch (error) {
      if (!duplicate(error)) throw error;
      // Concurrent attempts for different slots can collide on the same key.
      const winner = await Inventory.findOne(byKey).lean();
      if (!winner) throw error;
      return replay(winner, input);
    }
  }

  async list(organizationId: string) {
    const bookings = await Inventory.find({
      organizationId, "reservation.key": { $exists: true },
    }).sort({ updatedAt: -1, _id: -1 }).limit(100).lean();
    return bookings.map(appointment);
  }
}
