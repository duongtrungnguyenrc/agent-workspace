import { SddError } from "../../../cli/errors.mjs";

export class PolicyDenial extends SddError {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}
