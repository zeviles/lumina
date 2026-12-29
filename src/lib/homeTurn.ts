/** Home's rows change four times a day: which titles they are picked from, and their order. */
export const homeTurn = (now = Date.now()) => Math.floor(now / (6 * 3600_000));
