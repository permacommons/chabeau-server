/** Failures that a message asks for, such as `fail 529 2`. */

import crypto from 'crypto';

const MESSAGES = {
  429: 'Rate limit reached. Try again later.',
  503: 'The service is unavailable.',
  529: 'Overloaded'
};

/**
 * Parse a `fail` command.
 * @returns {{kind: number|'drop'|'stream', times: number, retryAfter?: string}|null}
 */
function parseFailCommand(input) {
  const [, kind, times = '1', retryAfter] =
    /^\s*fail\s+([45]\d\d|drop|stream)(?:\s+(\d+))?(?:\s+after\s+(\d+))?\s*$/.exec(input) ?? [];
  return kind ? { kind: Number(kind) || kind, times: Number(times), retryAfter } : null;
}

const getFailureMessage = status => MESSAGES[status] ?? `ELIZA was asked to fail with ${status}.`;

/** Counts how often each request has failed. */
class FailureCounter {
  #counts = new Map();

  /** Whether to fail once more. Starts over once the request got its reply. */
  shouldFail(request, times) {
    const key = crypto.createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const count = this.#counts.get(key) ?? 0;
    if (count < times) {
      this.#counts.set(key, count + 1);
      return true;
    }
    this.#counts.delete(key);
    return false;
  }
}

export { FailureCounter, getFailureMessage, parseFailCommand };
