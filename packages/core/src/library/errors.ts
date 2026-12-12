export class MangaNotFoundError extends Error {
  constructor(id: number) {
    super(`series ${id} not found`);
    this.name = 'MangaNotFoundError';
  }
}

export class SourceNotFoundError extends Error {
  constructor(id: number) {
    super(`source ${id} not found`);
    this.name = 'SourceNotFoundError';
  }
}

export class CategoryNotFoundError extends Error {
  constructor(id: number) {
    super(`category ${id} not found`);
    this.name = 'CategoryNotFoundError';
  }
}

export class CategoryExistsError extends Error {
  constructor(name: string) {
    super(`a category named "${name}" already exists`);
    this.name = 'CategoryExistsError';
  }
}

export class CategoryNameError extends Error {
  constructor() {
    super('category name must not be empty');
    this.name = 'CategoryNameError';
  }
}

export class InvalidCategoryOrderError extends Error {
  constructor() {
    super('reordering categories needs every category id exactly once');
    this.name = 'InvalidCategoryOrderError';
  }
}

export class ChapterNotFoundError extends Error {
  constructor(id: number) {
    super(`chapter ${id} not found`);
    this.name = 'ChapterNotFoundError';
  }
}

/** A caller passed a number that cannot be stored (negative, fractional where whole is needed, not finite). */
export class InvalidValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidValueError';
  }
}

/** The source answered, but with no pages (or no text) for the chapter. */
export class NoPagesError extends Error {
  constructor(chapterId: number) {
    super(`the source returned nothing to read for chapter ${chapterId}`);
    this.name = 'NoPagesError';
  }
}

/** Categories only apply to a series that is in the library. */
export class NotInLibraryError extends Error {
  constructor(readonly mangaId: number) {
    super(`series ${mangaId} is not in the library, so it cannot be put into categories`);
    this.name = 'NotInLibraryError';
  }
}
