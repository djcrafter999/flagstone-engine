import { defineClient } from '@flagstone-engine/client';
import { type Npc, NpcTag, npcModule } from './shared.ts';

/** The npc module's browser API. */
export interface NpcClientApi {
  /** Whether an entity is an NPC hostile to players. */
  hostile(entity: number): boolean;
  /** An NPC content object by ID (names for quest logs and dialogue windows). */
  npc(id: string): Npc | undefined;
  /** The NPC content ID of an entity, if it is an NPC. */
  npcOf(entity: number): string | undefined;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    npc: NpcClientApi;
  }
}

const HOSTILE = '#ff6b5e';
const FRIENDLY = '#9fe28a';

/** Colours NPC names: red for hostile, green for friendly. */
export const npc = defineClient(npcModule, (ctx): NpcClientApi => {
  ctx.decorate((e) => {
    const tag = e.get(NpcTag);
    return tag === undefined ? undefined : { labelColor: tag.hostile ? HOSTILE : FRIENDLY };
  });
  const npcs = ctx.content('npcs');
  return {
    hostile: (entity) => ctx.entity(entity)?.get(NpcTag)?.hostile === true,
    npc: (id) => npcs.get(id),
    npcOf: (entity) => ctx.entity(entity)?.get(NpcTag)?.id,
  };
});
