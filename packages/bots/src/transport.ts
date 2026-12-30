import type { CodecName, Frame } from '@flagstone-engine/protocol';

/** A bot's connection to a server: real WebSocket or testkit's in-memory pipe. */
export interface BotTransport {
  /** The codec both ends use on this connection. */
  readonly codec: CodecName;
  send(frame: Frame): void;
  close(): void;
  onFrame(listener: (frame: Frame) => void): void;
  onClose(listener: (reason: string) => void): void;
}

/** How a bot waits for server time to pass. */
export interface BotClock {
  /** Resolves after about one server tick. In tests this advances simulated time. */
  nextTick(): Promise<void>;
}

/**
 * A connection with network delay: `later` holds everything on its way, in
 * both directions, and must run what it is given in order. Frames sent before
 * a close still arrive; after its own `close()` a bot hears nothing more.
 */
export function delayTransport(transport: BotTransport, later: (deliver: () => void) => void): BotTransport {
  const closeListeners: ((reason: string) => void)[] = [];
  let open = true;
  const shut = (reason: string): void => {
    if (!open) return;
    open = false;
    for (const l of closeListeners) l(reason);
  };
  transport.onClose((reason) => later(() => shut(reason)));
  return {
    codec: transport.codec,
    send: (frame) => {
      if (open) later(() => transport.send(frame));
    },
    close: () => {
      if (!open) return;
      shut('closed by client');
      later(() => transport.close());
    },
    onFrame: (l) =>
      transport.onFrame((frame) =>
        later(() => {
          if (open) l(frame);
        }),
      ),
    onClose: (l) => closeListeners.push(l),
  };
}

/** A clock that waits on the wall clock, for bots against a running server. */
export function realtimeClock(tickRate: number): BotClock {
  const ms = 1000 / tickRate;
  return { nextTick: () => new Promise((done) => setTimeout(done, ms)) };
}

/**
 * Opens a WebSocket with the platform's built-in client and adapts it to a
 * BotTransport. The codec (default binary) is asked for with `?codec=`.
 */
export function webSocketTransport(url: string, codec: CodecName = 'bin'): Promise<BotTransport> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    target.searchParams.set('codec', codec);
    const ws = new WebSocket(target);
    ws.binaryType = 'arraybuffer';
    const frameListeners: ((frame: Frame) => void)[] = [];
    const closeListeners: ((reason: string) => void)[] = [];
    ws.addEventListener('message', (event) => {
      const data: unknown = event.data;
      const frame = typeof data === 'string' ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
      if (frame !== null) for (const l of frameListeners) l(frame);
    });
    ws.addEventListener('close', (event) => {
      for (const l of closeListeners) l(event.reason || 'closed');
    });
    ws.addEventListener('error', () => reject(new Error(`Could not connect to ${url}.`)), { once: true });
    ws.addEventListener(
      'open',
      () =>
        resolve({
          codec,
          send: (frame) => ws.send(frame),
          close: () => ws.close(),
          onFrame: (l) => frameListeners.push(l),
          onClose: (l) => closeListeners.push(l),
        }),
      { once: true },
    );
  });
}
