export type ImageErrorCode = 'NOT_AN_IMAGE' | 'TOO_LARGE' | 'BAD_STATUS' | 'BUSY' | 'TIMEOUT';

/** The server answered, but not with a usable image. Nothing was cached. */
export class ImageError extends Error {
  readonly code: ImageErrorCode;
  /** The HTTP status, set for BAD_STATUS so callers can tell a busy server (429, 5xx) from a missing page. */
  readonly status: number | undefined;
  constructor(code: ImageErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'ImageError';
    this.code = code;
    this.status = status;
  }
}
