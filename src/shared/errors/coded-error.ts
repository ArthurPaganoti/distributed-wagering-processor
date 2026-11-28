export abstract class CodedError extends Error {
  protected constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);

    this.name = new.target.name;
  }
}
