// The messaging boundary: adapters translate provider payloads and failures; the phone runtime owns conversations and delivery.
export interface PhoneRoute { provider: string; enabled: boolean; driver: string; line: string; threadId: string; revision: string; spaceId?: string }
export interface PhoneContext { route: PhoneRoute; credentials: Record<string, string> }
export interface CredentialField { key: string; label: string }
export interface PhoneWebhook { url: string; secret: string; id?: string }
export interface PhoneWebhookConnection { secret: string; id: string }
export interface PhoneAttachment { id: string; name: string; mimeType: string; size?: number }
export type PhoneEvent =
  | { kind: "message"; id: string; sender: string; recipient: string; text: string; attachment: boolean; files?: PhoneAttachment[]; replyTo?: string; spaceId?: string }
  | { kind: "reaction"; id: string; sender: string; recipient: string; target: string; emoji: string }
  | { kind: "delivery"; id: string; status: "delivered" | "failed" };
export type PhoneSendResult =
  | { status: "accepted"; handle: string }
  | { status: "retry"; afterMs: number; error: string }
  | { status: "failed" | "uncertain"; error: string };
export interface PhoneAdapter {
  id: string;
  label: string;
  credentialFields: CredentialField[];
  defaultLine?: string;
  lineHelp?: string;
  /** Code points per message; the adapter must account for its provider's byte or UTF-16 limits. */
  maxTextLength: number;
  validateAddresses(driver: string, line: string): void;
  authenticate(headers: Headers, secret: string, rawBody: Uint8Array): boolean;
  /** Validate untrusted payloads here; null means an event this channel does not handle. */
  parseWebhook(body: unknown): PhoneEvent | null;
  test(context: PhoneContext): Promise<void>;
  connect(context: PhoneContext, webhook: PhoneWebhook): Promise<void | PhoneWebhookConnection>;
  read?(context: PhoneContext, target: string): Promise<void>;
  download?(context: PhoneContext, file: PhoneAttachment, maxBytes: number): Promise<Buffer>;
  sendFile?(context: PhoneContext, file: { name: string; mimeType: string; bytes: Buffer }): Promise<PhoneSendResult>;
  reply?(context: PhoneContext, target: string, text: string): Promise<PhoneSendResult>;
  react?(context: PhoneContext, target: string, emoji: string): Promise<PhoneSendResult>;
  typing?(context: PhoneContext, state: "start" | "stop"): Promise<void>;
  send(context: PhoneContext, text: string): Promise<PhoneSendResult>;
}
