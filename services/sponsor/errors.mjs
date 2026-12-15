export class SponsorError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
