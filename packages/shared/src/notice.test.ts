import { describe, expect, it } from 'vitest';
import { NOTICE_TEXT } from './notice';

describe('NOTICE_TEXT', () => {
  it('equals the exact string from the plan', () => {
    expect(NOTICE_TEXT).toBe(
      'You are adding a third-party source repository. This app does not provide, review, host, or endorse any source and has no affiliation with any content provider. Sources you add fetch content from third-party sites on your behalf. You are responsible for making sure your use of any source complies with the law and the terms of the sites involved. Sources can be written by anyone and run code on your device inside a sandbox.',
    );
  });
});
