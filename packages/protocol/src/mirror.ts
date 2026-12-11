import { CHUNK_SIZE, type ChunkRef, type MessageOf, type ServerMessage } from './messages.ts';

type Enter = MessageOf<ServerMessage, 'enter'>;
type Chunk = MessageOf<ServerMessage, 'chunk'>;

const chunkKey = (floor: number, cx: number, cy: number): string => `${floor}/${cx}/${cy}`;

/**
 * A client's copy of the replicated world, built from server messages.
 * Shared by the browser client and bots. Component values are kept as
 * received; readers parse them with the component schemas.
 *
 * Chunks in view are tracked as refs (from `enter` and `chunkRefs`); their
 * tile data is cached by hash and kept when a chunk leaves view, so
 * walking back needs no new request unless the chunk changed.
 */
export class WorldMirror {
  tick = 0;
  self: number | null = null;
  map: Enter['map'] | null = null;
  mapId: string | null = null;
  readonly entities = new Map<number, Record<string, unknown>>();
  private readonly refs = new Map<string, ChunkRef>();
  private readonly chunks = new Map<string, Chunk>();
  private readonly requested = new Set<string>();
  /** Bumped whenever tile data in view changes; renderers redraw when it moves. */
  tileVersion = 0;

  /** Applies a server message. Returns true if world state changed. */
  apply(message: ServerMessage): boolean {
    switch (message.t) {
      case 'enter':
        this.entities.clear();
        this.self = message.self;
        this.map = message.map;
        this.mapId = message.mapId;
        this.tick = message.tick;
        this.refs.clear();
        this.chunks.clear();
        this.requested.clear();
        for (const r of message.chunkRefs) this.refs.set(chunkKey(r.floor, r.cx, r.cy), r);
        for (const e of message.entities) this.entities.set(e.id, { ...e.c });
        this.tileVersion++;
        return true;
      case 'delta':
        this.tick = message.tick;
        for (const e of message.enter) this.entities.set(e.id, { ...e.c });
        for (const e of message.update) {
          const current = this.entities.get(e.id);
          if (current !== undefined) this.entities.set(e.id, { ...current, ...e.c });
        }
        for (const id of message.leave) this.entities.delete(id);
        return true;
      case 'mapProperties':
        if (this.map !== null) this.map = { ...this.map, properties: message.properties };
        return true;
      case 'chunkRefs':
        for (const k of message.drop) this.refs.delete(chunkKey(k.floor, k.cx, k.cy));
        for (const r of message.add) this.refs.set(chunkKey(r.floor, r.cx, r.cy), r);
        this.tileVersion++;
        return true;
      case 'chunk': {
        const key = chunkKey(message.floor, message.cx, message.cy);
        this.chunks.set(key, message);
        this.requested.delete(`${key}@${message.hash}`);
        this.tileVersion++;
        return true;
      }
      case 'tiles': {
        const key = chunkKey(message.floor, message.cx, message.cy);
        const chunk = this.chunks.get(key);
        const ref = this.refs.get(key);
        if (ref !== undefined) this.refs.set(key, { ...ref, hash: message.hash });
        if (chunk === undefined) return true;
        const layers = chunk.layers.map((l) => ({ id: l.id, tiles: [...l.tiles] }));
        for (const t of message.tiles) {
          const layer = layers.find((l) => l.id === t.layer);
          if (layer !== undefined) layer.tiles[(t.y % CHUNK_SIZE) * CHUNK_SIZE + (t.x % CHUNK_SIZE)] = t.tile;
        }
        this.chunks.set(key, { ...chunk, hash: message.hash, layers });
        this.tileVersion++;
        return true;
      }
      default:
        return false;
    }
  }

  /** Chunk refs in view, sorted by floor, row and column. */
  chunkRefs(): ChunkRef[] {
    return [...this.refs.values()].sort((a, b) => a.floor - b.floor || a.cy - b.cy || a.cx - b.cx);
  }

  /** Chunk refs in view whose data this mirror does not hold at that hash. */
  missingChunks(): ChunkRef[] {
    return this.chunkRefs().filter((r) => this.chunks.get(chunkKey(r.floor, r.cx, r.cy))?.hash !== r.hash);
  }

  /** Missing chunks not yet asked for; marks them as asked. Send a `needChunk` for each. */
  chunksToRequest(): ChunkRef[] {
    const out = this.missingChunks().filter((r) => !this.requested.has(`${chunkKey(r.floor, r.cx, r.cy)}@${r.hash}`));
    for (const r of out) this.requested.add(`${chunkKey(r.floor, r.cx, r.cy)}@${r.hash}`);
    return out;
  }

  /** Whether a chunk is in view. */
  inView(floor: number, cx: number, cy: number): boolean {
    return this.refs.has(chunkKey(floor, cx, cy));
  }

  /** A chunk's data if this mirror holds it. */
  chunk(floor: number, cx: number, cy: number): Chunk | undefined {
    return this.chunks.get(chunkKey(floor, cx, cy));
  }

  /** The global tile ID on a layer (by index), 0 if empty, or -1 if the chunk is not loaded. */
  tileAt(x: number, y: number, floor = 0, layer = 0): number {
    if (x < 0 || y < 0) return -1;
    const chunk = this.chunks.get(chunkKey(floor, Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
    return chunk?.layers[layer]?.tiles[(y % CHUNK_SIZE) * CHUNK_SIZE + (x % CHUNK_SIZE)] ?? -1;
  }
}
