import { describe, expect, it } from 'vitest';
import { packageName } from '../src/index.ts';

describe('@flagstone-engine/bots', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@flagstone-engine/bots');
  });
});
