/** The consent notice shown (verbatim) before a repository is added. Tests compare against the literal string. */
export const NOTICE_TEXT =
  'You are adding a third-party source repository. This app does not provide, review, host, or endorse any source and has no affiliation with any content provider. Sources you add fetch content from third-party sites on your behalf. You are responsible for making sure your use of any source complies with the law and the terms of the sites involved. Sources can be written by anyone and run code on your device inside a sandbox.';

/**
 * The second notice, shown with {@link NOTICE_TEXT} when the repository lists Android extensions. The first notice says
 * sources run in a sandbox, which is not true here, so this one says what is.
 */
export const APK_NOTICE_TEXT =
  'The extensions in this repository are Android programs. They run on your device with access to the network and are not sandboxed like the sources in the first notice. This app does not provide, review, host, or endorse any extension. Only add a repository you trust, and only install extensions from people you trust.';
