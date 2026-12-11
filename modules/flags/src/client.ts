import { defineClient } from '@flagstone-engine/client';
import { Flags, flagsModule } from './shared.ts';

/** The flags module's browser API: the player's own flags (read only; the server sets them). */
export interface FlagsClientApi {
  get(flag: string): number;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    flags: FlagsClientApi;
  }
}

/** The flags module's browser part: list it in `modules` in flagstone.config.ts. */
export const flags = defineClient(
  flagsModule,
  (ctx): FlagsClientApi => ({
    get: (flag) => {
      const self = ctx.self();
      return (self === null ? undefined : ctx.entity(self)?.get(Flags)?.values[flag]) ?? 0;
    },
  }),
);
