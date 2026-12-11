/**
 * constants.ts
 *
 * Fixed values that used to be user-tunable "Context & Performance" settings.
 * They are no longer exposed in the UI; the AI model always runs with these
 * values.
 */

/** Token budget assumed for the model's context window (used for vault-map sizing). */
export const CONTEXT_WINDOW_TOKENS = 32768;

/** How many of the most recent chat turns are sent with each request. */
export const MAX_RECENT_MESSAGES = 20;

/** Maximum consecutive tool calls per turn (prevents infinite loops). */
export const MAX_TOOL_CALL_DEPTH = 8;

/** Upper limit for the length of one model reply (tokens). Required by Anthropic. */
export const MAX_OUTPUT_TOKENS = 4096;
