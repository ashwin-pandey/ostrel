/** A mistake the author can fix: bad directory, bad manifest, bad key file. The CLI prints the message only. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}
