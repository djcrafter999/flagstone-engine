import { describe, expect, it } from 'vitest';
import { packageName } from '../src/index.ts';

describe('@flagstone-engine/renderer-pixi', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@flagstone-engine/renderer-pixi');
  });
});
