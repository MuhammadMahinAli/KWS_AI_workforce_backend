import mongoose, { Schema, Document } from "mongoose";

export const demoStatuses = ["new", "scheduled", "closed-lost"] as const;
export type DemoStatus = (typeof demoStatuses)[number];

export interface IDemoRequest extends Document {
  fullName: string;
  businessName?: string;
  email: string;
  whatsapp?: string;
  industry?: string;
  aiEmployee?: string;
  preferredDate?: string;
  businessNeed?: string;
  demoMethod?: "video" | "whatsapp";
  status: DemoStatus;
  internalNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const DemoRequestSchema = new Schema<IDemoRequest>(
  {
    fullName: { type: String, required: true, trim: true },
    businessName: { type: String, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    whatsapp: { type: String, trim: true },
    industry: { type: String, trim: true },
    aiEmployee: { type: String, trim: true },
    preferredDate: { type: String, trim: true },
    businessNeed: { type: String, trim: true },
    demoMethod: { type: String, enum: ["video", "whatsapp"] },
    status: {
      type: String,
      enum: demoStatuses,
      default: "new",
    },
    internalNote: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

DemoRequestSchema.index({ status: 1 });
DemoRequestSchema.index({ createdAt: -1 });
DemoRequestSchema.index({ email: 1 });

export const DemoRequest = mongoose.model<IDemoRequest>(
  "DemoRequest",
  DemoRequestSchema
);
