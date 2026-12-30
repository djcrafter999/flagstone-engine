import type { z } from 'zod';
import { BinaryDecodeError, decodeBinary, encodeBinary, type KeyTables, newKeyTables } from './binary.ts';
import {
  type ClientMessage,
  ClientMessageSchema,
  MAX_EDITOR_INBOUND_BYTES,
  MAX_INBOUND_BYTES,
  type ServerMessage,
  ServerMessageSchema,
} from './messages.ts';

/** One encoded message on the wire: text for the JSON codec, bytes for the binary codec. */
export type Frame = string | Uint8Array<ArrayBuffer>;

/** The codecs a connection can choose with `/ws?codec=` (04-protocol.md). */
export type CodecName = 'json' | 'bin';

/** Reads a codec name from a query value; anything else means JSON. */
export function codecName(value: string | null | undefined): CodecName {
  return value === 'bin' ? 'bin' : 'json';
}

/** A decoded message, or why the frame is not one. */
export type DecodeResult<T> =
  | { readonly ok: true; readonly message: T }
  | { readonly ok: false; readonly error: string };

/** Turns messages into frames and back. Decoding validates against the message schemas. */
export interface Codec<Out, In> {
  encode(message: Out): Frame;
  decode(frame: Frame): DecodeResult<In>;
}

function jsonCodec<Out, In>(schema: z.ZodType<In>, maxLength: number): Codec<Out, In> {
  return {
    encode: (message) => JSON.stringify(message),
    decode(frame) {
      if (typeof frame !== 'string') return { ok: false, error: 'wrong_codec' };
      if (frame.length > maxLength) return { ok: false, error: 'too_large' };
      let raw: unknown;
      try {
        raw = JSON.parse(frame);
      } catch {
        return { ok: false, error: 'bad_json' };
      }
      const parsed = schema.safeParse(raw);
      return parsed.success ? { ok: true, message: parsed.data } : { ok: false, error: 'bad_message' };
    },
  };
}

function binaryCodec<Out, In>(schema: z.ZodType<In>, maxLength: number): Codec<Out, In> {
  return binaryCodecWith(schema, maxLength, newKeyTables());
}

function binaryCodecWith<Out, In>(schema: z.ZodType<In>, maxLength: number, tables: KeyTables): Codec<Out, In> {
  return {
    encode: (message) => encodeBinary(message, tables),
    decode(frame) {
      if (typeof frame === 'string') return { ok: false, error: 'wrong_codec' };
      if (frame.byteLength > maxLength) return { ok: false, error: 'too_large' };
      let raw: unknown;
      try {
        raw = decodeBinary(frame, tables);
      } catch (error) {
        if (error instanceof BinaryDecodeError) return { ok: false, error: 'bad_binary' };
        throw error;
      }
      const parsed = schema.safeParse(raw);
      return parsed.success ? { ok: true, message: parsed.data } : { ok: false, error: 'bad_message' };
    },
  };
}

/** Server side: encodes server messages, decodes and validates client messages. */
export const jsonServerCodec: Codec<ServerMessage, ClientMessage> = jsonCodec(ClientMessageSchema, MAX_INBOUND_BYTES);
/** Server side, for editor sessions: larger messages are allowed (edits carry whole maps). */
export const jsonEditorServerCodec: Codec<ServerMessage, ClientMessage> = jsonCodec(
  ClientMessageSchema,
  MAX_EDITOR_INBOUND_BYTES,
);
/** Client side: encodes client messages, decodes server messages. */
export const jsonClientCodec: Codec<ClientMessage, ServerMessage> = jsonCodec(
  ServerMessageSchema,
  Number.POSITIVE_INFINITY,
);

/**
 * A server-side binary codec (MessagePack with per-connection key tables) for
 * one connection: it remembers the keys it has seen, so each connection needs its own, and the editor limit applies throughout.
 * Editor sessions share the connection's key tables with the player codec.
 */
export function binaryServerCodecs(): {
  readonly player: Codec<ServerMessage, ClientMessage>;
  readonly editor: Codec<ServerMessage, ClientMessage>;
} {
  const tables = newKeyTables();
  const make = (max: number): Codec<ServerMessage, ClientMessage> => binaryCodecWith(ClientMessageSchema, max, tables);
  return { player: make(MAX_INBOUND_BYTES), editor: make(MAX_EDITOR_INBOUND_BYTES) };
}

/** A client-side binary codec for one connection (it remembers keys; make a new one per connection). */
export function binaryClientCodec(): Codec<ClientMessage, ServerMessage> {
  return binaryCodec(ServerMessageSchema, Number.POSITIVE_INFINITY);
}

/** The server's codecs for a new connection: one for players, one for editor sessions. */
export function serverCodecs(name: CodecName): {
  readonly player: Codec<ServerMessage, ClientMessage>;
  readonly editor: Codec<ServerMessage, ClientMessage>;
} {
  return name === 'bin' ? binaryServerCodecs() : { player: jsonServerCodec, editor: jsonEditorServerCodec };
}

/** The client's codec for a new connection. */
export function clientCodec(name: CodecName): Codec<ClientMessage, ServerMessage> {
  return name === 'bin' ? binaryClientCodec() : jsonClientCodec;
}
