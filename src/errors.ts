/** An error whose message is written for the user, in Portuguese. */
export class UserError extends Error {}

export class CancelledError extends Error {}

export const userMessage = (error: unknown, fallback: string): string => {
  if (error instanceof UserError) return error.message;
  console.error(error);
  return fallback;
};
