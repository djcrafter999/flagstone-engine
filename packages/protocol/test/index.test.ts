import { describe, expect, it } from 'vitest';
import { packageName } from '../src/index.ts';

describe('@flagstone-engine/protocol', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@flagstone-engine/protocol');
  });
});
