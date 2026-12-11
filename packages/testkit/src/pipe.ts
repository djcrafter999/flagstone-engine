import type { BotTransport } from '@flagstone-engine/bots';
import type { CodecName, Frame } from '@flagstone-engine/protocol';
import type { GameServer } from '@flagstone-engine/server';

/**
 * An in-memory connection between a bot and an in-process server. Frames
 * still go through a codec on both sides (binary unless asked otherwise). Delivery is in order and
 * before the next tick, so the only clock is the simulated tick (decision
 * 0011); frames to the bot arrive in a microtask, like a socket, so a bot's
 * decoding does not count as server tick time.
 */
export function pipe(server: GameServer, codec: CodecName = 'bin'): BotTransport {
  const frameListeners: ((frame: Frame) => void)[] = [];
  const closeListeners: ((reason: string) => void)[] = [];
  let open = true;
  const shut = (reason: string): void => {
    if (!open) return;
    open = false;
    for (const l of closeListeners) l(reason);
  };
  const handle = server.openConnection({
    send: (frame) => {
      queueMicrotask(() => {
        if (open) for (const l of frameListeners) l(frame);
      });
    },
    // After the frames sent before it, as on a socket.
    close: (reason) => queueMicrotask(() => shut(reason)),
    codec,
  });
  return {
    codec,
    send: (frame) => {
      if (open) handle.receive(frame);
    },
    close: () => {
      if (!open) return;
      handle.closed();
      shut('closed by client');
    },
    onFrame: (l) => frameListeners.push(l),
    onClose: (l) => closeListeners.push(l),
  };
}
