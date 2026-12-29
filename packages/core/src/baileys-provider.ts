import type { Boom } from '@hapi/boom';
import makeWASocket, {
  BufferJSON,
  DisconnectReason,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
  type WASocket,
} from 'baileys';
import {
  ProviderError,
  safeFetchMediaBytes,
  type InboundMessage,
  type Logger,
  type MessageReceipt,
  type OutboundMessage,
  type ProviderEvent,
} from '@featherwa/shared';
import type { EncryptedAuthStore } from '@featherwa/storage';
import type { ProviderEventHandler, WhatsAppProvider } from './provider.js';

export interface BaileysProviderOptions {
  readonly authStore: EncryptedAuthStore;
  readonly logger: Logger;
  readonly connectTimeoutMs?: number;
}

/**
 * Baileys v7 adapter implementing WhatsAppProvider.
 * Configured for minimal memory footprint:
 * - No full history synchronization
 * - No eager media downloading
 * - Encrypted SQLite-backed auth state
 * - Deterministic listener and socket cleanup
 */
export class BaileysProvider implements WhatsAppProvider {
  private readonly authStore: EncryptedAuthStore;
  private readonly logger: Logger;
  private readonly connectTimeoutMs: number;
  private readonly sockets = new Map<string, WASocket>();
  private readonly connectedSessions = new Set<string>();
  private readonly handlers = new Set<ProviderEventHandler>();

  constructor(options: BaileysProviderOptions) {
    this.authStore = options.authStore;
    this.logger = options.logger.child({ component: 'BaileysProvider' });
    this.connectTimeoutMs = options.connectTimeoutMs ?? 30_000;
  }

  public onEvent(handler: ProviderEventHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  public isConnected(sessionId: string): boolean {
    return this.connectedSessions.has(sessionId);
  }

  public async connect(sessionId: string): Promise<void> {
    if (this.sockets.has(sessionId)) {
      await this.disconnect(sessionId);
    }

    const { state, saveCreds } = this.createAuthState(sessionId);
    const sockLogger = this.logger.child({ sessionId, level: 'warn' });

    const sock = makeWASocket({
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, sockLogger),
      },
      logger: sockLogger,
      connectTimeoutMs: this.connectTimeoutMs,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
    });

    this.sockets.set(sessionId, sock);

    sock.ev.on('creds.update', () => {
      if (this.sockets.get(sessionId) !== sock) return;
      try {
        saveCreds();
      } catch (err) {
        this.logger.error({ err, sessionId }, 'Failed to persist encrypted credentials');
      }
    });

    sock.ev.on('connection.update', (update) => {
      if (this.sockets.get(sessionId) !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr !== undefined) {
        this.emit({
          type: 'session.qr',
          sessionId,
          qr,
          expiresAt: Date.now() + 60_000,
          timestamp: Date.now(),
        });
      }

      if (connection === 'open') {
        this.connectedSessions.add(sessionId);
        this.emit({
          type: 'session.status',
          sessionId,
          status: 'connected',
          previousStatus: 'connecting',
          timestamp: Date.now(),
        });
      } else if (connection === 'close') {
        const boomError = lastDisconnect?.error as Boom | undefined;
        const statusCode = boomError?.output?.statusCode;
        const loggedOut = statusCode === Number(DisconnectReason.loggedOut);

        this.cleanupSocket(sessionId, sock);

        if (loggedOut) {
          this.authStore.clear(sessionId);
          this.emit({
            type: 'session.status',
            sessionId,
            status: 'logged_out',
            previousStatus: 'connected',
            reason: 'Logged out from WhatsApp',
            timestamp: Date.now(),
          });
        } else {
          this.emit({
            type: 'session.status',
            sessionId,
            status: 'reconnecting',
            previousStatus: 'connected',
            reason: boomError?.message ?? 'Connection closed',
            timestamp: Date.now(),
          });
        }
      }
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (this.sockets.get(sessionId) !== sock) return;
      if (type !== 'notify') {
        return;
      }
      for (const msg of messages) {
        if (msg.key.fromMe === true || msg.message === undefined || msg.message === null) {
          continue;
        }
        const remoteJid = msg.key.remoteJid ?? '';
        const text =
          msg.message.conversation ??
          msg.message.extendedTextMessage?.text ??
          msg.message.imageMessage?.caption ??
          msg.message.documentMessage?.caption ??
          undefined;

        const inbound: InboundMessage = {
          messageId: msg.key.id ?? '',
          sessionId,
          from: remoteJid,
          ...(msg.key.remoteJidAlt !== undefined && msg.key.remoteJidAlt !== null
            ? { fromAlt: msg.key.remoteJidAlt }
            : {}),
          ...(msg.key.participant !== undefined && msg.key.participant !== null
            ? { participant: msg.key.participant }
            : {}),
          ...(msg.pushName !== undefined && msg.pushName !== null
            ? { pushName: msg.pushName }
            : {}),
          isGroup: remoteJid.endsWith('@g.us'),
          type: Object.keys(msg.message)[0] ?? 'unknown',
          ...(text !== undefined ? { text } : {}),
          timestamp: Number(msg.messageTimestamp ?? Math.floor(Date.now() / 1000)) * 1000,
        };

        this.emit({
          type: 'message.received',
          sessionId,
          message: inbound,
          timestamp: Date.now(),
        });
      }
    });
  }

  public disconnect(sessionId: string): Promise<void> {
    const sock = this.sockets.get(sessionId);
    if (sock !== undefined) {
      this.cleanupSocket(sessionId, sock);
    }
    return Promise.resolve();
  }

  public async logout(sessionId: string): Promise<void> {
    const sock = this.sockets.get(sessionId);
    if (sock !== undefined) {
      try {
        await sock.logout();
      } finally {
        this.cleanupSocket(sessionId, sock);
      }
    }
    this.authStore.clear(sessionId);
  }

  public async sendMessage(sessionId: string, message: OutboundMessage): Promise<MessageReceipt> {
    const sock = this.sockets.get(sessionId);
    if (sock === undefined) {
      throw new ProviderError(`Session "${sessionId}" has no active socket`);
    }

    let result;
    if (message.type === 'text') {
      result = await sock.sendMessage(message.to, { text: message.text });
    } else if (message.type === 'image') {
      const mediaBuffer = await safeFetchMediaBytes(message.mediaUrl);
      result = await sock.sendMessage(message.to, {
        image: mediaBuffer,
        mimetype: message.mimeType,
        ...(message.caption !== undefined ? { caption: message.caption } : {}),
      });
    } else {
      const mediaBuffer = await safeFetchMediaBytes(message.mediaUrl);
      result = await sock.sendMessage(message.to, {
        document: mediaBuffer,
        mimetype: message.mimeType,
        fileName: message.fileName ?? 'document',
        ...(message.caption !== undefined ? { caption: message.caption } : {}),
      });
    }

    return {
      messageId: result?.key.id ?? '',
      sessionId,
      to: message.to,
      timestamp: Date.now(),
    };
  }

  public async dispose(): Promise<void> {
    const ids = Array.from(this.sockets.keys());
    for (const id of ids) {
      await this.disconnect(id);
    }
    this.handlers.clear();
  }

  private cleanupSocket(sessionId: string, sock: WASocket): void {
    this.connectedSessions.delete(sessionId);
    this.sockets.delete(sessionId);
    try {
      sock.ev.removeAllListeners('creds.update');
      sock.ev.removeAllListeners('connection.update');
      sock.ev.removeAllListeners('messages.upsert');
      void sock.end(undefined);
    } catch (err) {
      this.logger.debug({ err, sessionId }, 'Error during socket cleanup');
    }
  }

  private emit(event: ProviderEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event);
      } catch (err) {
        this.logger.warn({ err, eventType: event.type }, 'Provider event handler threw');
      }
    }
  }

  private createAuthState(sessionId: string): {
    state: AuthenticationState;
    saveCreds: () => void;
  } {
    const rawCreds = this.authStore.loadCreds<string>(sessionId);
    const creds: AuthenticationCreds =
      rawCreds !== undefined
        ? (JSON.parse(rawCreds, BufferJSON.reviver) as AuthenticationCreds)
        : initAuthCreds();

    const saveCreds = (): void => {
      this.authStore.saveCreds(sessionId, JSON.stringify(creds, BufferJSON.replacer));
    };

    const keys: AuthenticationState['keys'] = {
      get: <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const rawMap = this.authStore.getKeys<string>(sessionId, String(type), ids);
        const parsed: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const [id, raw] of Object.entries(rawMap)) {
          parsed[id] = JSON.parse(raw, BufferJSON.reviver) as SignalDataTypeMap[T];
        }
        return parsed;
      },
      set: (data: SignalDataSet) => {
        const serialized: Record<string, Record<string, unknown>> = {};
        for (const [type, byId] of Object.entries(data)) {
          if (byId === undefined) continue;
          const bucket: Record<string, unknown> = {};
          for (const [id, val] of Object.entries(byId)) {
            bucket[id] =
              val === null || val === undefined ? null : JSON.stringify(val, BufferJSON.replacer);
          }
          serialized[type] = bucket;
        }
        this.authStore.setKeys(sessionId, serialized);
      },
    };

    return {
      state: { creds, keys },
      saveCreds,
    };
  }
}
