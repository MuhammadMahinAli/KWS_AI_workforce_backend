import mongoose, { Schema, Document } from "mongoose";

export const contactStatuses = ["unread", "contacted", "follow-up", "archived"] as const;
export type ContactStatus = (typeof contactStatuses)[number];

export interface IContactMessage extends Document {
  fullName: string;
  businessName?: string;
  workEmail: string;
  phone?: string;
  website?: string;
  industry?: string;
  reason?: string;
  aiEmployee?: string;
  message: string;
  status: ContactStatus;
  internalNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const ContactMessageSchema = new Schema<IContactMessage>(
  {
    fullName: { type: String, required: true, trim: true },
    businessName: { type: String, trim: true },
    workEmail: { type: String, required: true, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    website: { type: String, trim: true },
    industry: { type: String, trim: true },
    reason: { type: String, trim: true },
    aiEmployee: { type: String, trim: true },
    message: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: contactStatuses,
      default: "unread",
    },
    internalNote: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

ContactMessageSchema.index({ status: 1 });
ContactMessageSchema.index({ createdAt: -1 });
ContactMessageSchema.index({ workEmail: 1 });

export const ContactMessage = mongoose.model<IContactMessage>(
  "ContactMessage",
  ContactMessageSchema
);
