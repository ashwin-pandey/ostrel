import { describe, expect, it } from 'vitest';
import { SUPPORTED_SDK, signedMessage } from './signed-message';

const HEX = 'ab'.repeat(32);

describe('signedMessage', () => {
  it('returns the exact UTF-8 bytes of "reader-pkg-v1\\ncom.example.x\\n3\\n<64 hex>"', () => {
    const expected = new TextEncoder().encode(
      'reader-pkg-v1\ncom.example.x\n3\nabababababababababababababababababababababababababababababababab',
    );
    expect(Array.from(signedMessage('com.example.x', 3, HEX))).toEqual(Array.from(expected));
  });

  it('differs when id or version differs', () => {
    const base = Array.from(signedMessage('com.example.x', 3, HEX));
    expect(Array.from(signedMessage('com.example.y', 3, HEX))).not.toEqual(base);
    expect(Array.from(signedMessage('com.example.x', 4, HEX))).not.toEqual(base);
  });

  it('SUPPORTED_SDK is 1', () => {
    expect(SUPPORTED_SDK).toBe(1);
  });
});
