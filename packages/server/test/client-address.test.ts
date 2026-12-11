import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientAddress } from '../src/host.ts';

const req = (remote: string, xff?: string | string[]): IncomingMessage =>
  ({
    socket: { remoteAddress: remote },
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  }) as unknown as IncomingMessage;

describe('clientAddress', () => {
  it('uses the socket address unless a trusted proxy on this machine forwarded the request', () => {
    expect(clientAddress(req('203.0.113.9', '1.2.3.4'), true)).toBe('203.0.113.9');
    expect(clientAddress(req('127.0.0.1', '1.2.3.4'), false)).toBe('127.0.0.1');
    expect(clientAddress(req('127.0.0.1'), true)).toBe('127.0.0.1');
  });

  it('takes the last X-Forwarded-For entry, the one the proxy added, so clients cannot pick their address', () => {
    expect(clientAddress(req('127.0.0.1', 'spoofed, 198.51.100.7'), true)).toBe('198.51.100.7');
    expect(clientAddress(req('::1', ['10.0.0.1', '198.51.100.8 ']), true)).toBe('198.51.100.8');
  });
});
