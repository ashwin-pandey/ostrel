/**
 * Where one page image of a chapter comes from (Phase 4). `local` is a file the download service wrote under
 * Application Support (app-relative `path`, shown with convertFileSrc); `remote` is fetched through the image service.
 */
export type PageRef =
  | {
      kind: 'remote';
      sourceId: number;
      url: string;
      /** The image address when the source gives one with the page; without it the image service resolves `url` (two-step sources). */
      imageUrl?: string;
      headers?: Record<string, string>;
    }
  | { kind: 'local'; path: string; mime: string };
