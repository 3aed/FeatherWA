import type { MessageReceipt, OutboundMessage, ProviderEvent } from '@featherwa/shared';

export type ProviderEventHandler = (event: ProviderEvent) => void;

/**
 * Protocol-agnostic abstraction for a multi-session WhatsApp engine.
 */
export interface WhatsAppProvider {
  connect(sessionId: string): Promise<void>;
  disconnect(sessionId: string): Promise<void>;
  logout(sessionId: string): Promise<void>;
  requestPairingCode?(sessionId: string, phoneNumber: string): Promise<string>;
  sendMessage(sessionId: string, message: OutboundMessage): Promise<MessageReceipt>;
  isConnected(sessionId: string): boolean;
  onEvent(handler: ProviderEventHandler): () => void;
  dispose(): Promise<void>;
}
