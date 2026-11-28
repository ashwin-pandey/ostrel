export type ImageErrorCode = 'NOT_AN_IMAGE' | 'TOO_LARGE' | 'BAD_STATUS';

/** The server answered, but not with a usable image. Nothing was cached. */
export class ImageError extends Error {
  readonly code: ImageErrorCode;
  constructor(code: ImageErrorCode, message: string) {
    super(message);
    this.name = 'ImageError';
    this.code = code;
  }
}
