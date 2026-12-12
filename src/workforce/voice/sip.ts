import { createHash } from "node:crypto";

export const scenarios = ["services", "pricing", "demo"] as const;

export interface SipCall {
  callId: string;
  direction: "inbound" | "outbound";
  simulated: boolean;
}

interface CallRequest {
  organizationId: string;
  idempotencyKey: string;
}

/** Internal boundary. Eligibility, reservations and verified inbound routing precede these calls. */
export interface SipProvider {
  dial(request: CallRequest & { to: string }): Promise<SipCall>;
  accept(request: CallRequest & { providerCallId: string }): Promise<SipCall>;
}

/** Deterministic receipts only. No network activity, phone number retention or simulated pickup. */
export class MockSipProvider implements SipProvider {
  async dial(request: CallRequest & { to: string }): Promise<SipCall> {
    if (!request.to.trim()) throw new Error("Missing destination");
    return this.receipt(request, "outbound");
  }

  async accept(request: CallRequest & { providerCallId: string }): Promise<SipCall> {
    if (!request.providerCallId.trim()) throw new Error("Missing provider call ID");
    return this.receipt(request, "inbound");
  }

  private receipt({ organizationId, idempotencyKey }: CallRequest, direction: SipCall["direction"]): SipCall {
    if (!organizationId.trim() || !idempotencyKey.trim()) throw new Error("Missing SIP scope");
    const digest = createHash("sha256")
      .update(JSON.stringify([organizationId, direction, idempotencyKey]))
      .digest("hex");
    return { callId: "mock-" + digest, direction, simulated: true };
  }
}
