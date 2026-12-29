/** "Re: Fwd: Hello" → "Hello". */
export const bareSubject = (s: string) => s.replace(/^\s*((re|fwd?|tr|aw|wg|sv|rif|antw)\s*(\[\d+\])?\s*:\s*)+/i, "").trim();
