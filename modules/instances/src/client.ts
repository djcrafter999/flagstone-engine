import { defineClient } from '@flagstone-engine/client';
import { instancesModule } from './shared.ts';

/** The instances module has nothing in the browser: which instance a player is in is the server's business. */
export const instances = defineClient(instancesModule, () => ({}));
