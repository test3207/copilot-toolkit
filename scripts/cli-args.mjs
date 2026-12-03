// cli-args.mjs -- strict command-line parsing shared by the helper scripts.
//
// Wraps node:util.parseArgs in strict mode, so the failure classes hand-rolled parsers kept
// reintroducing all become usage errors: an unknown option, an option without its value, a value
// that looks like another option, a repeated single-value option, and a stray or missing
// positional argument. Each script catches UsageError and reports it in its own documented
// format and exit code. Messages are one line; Node's hints (such as --opt=-value for a value
// that starts with a dash) are kept.

import { parseArgs } from 'node:util';

export class UsageError extends Error {}

// options: a node:util.parseArgs option spec. positionals: [min, max] count of positional
// arguments (Infinity for no upper bound). Returns { values, positionals }.
export function parseCli(argv, { options = {}, positionals: [min, max] = [0, 0] } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, strict: true, allowPositionals: max > 0, tokens: true });
  } catch (error) {
    // Only the caller's arguments are a usage error; a malformed option spec is a bug in the script.
    if (!String(error.code).startsWith('ERR_PARSE_ARGS')) throw error;
    throw new UsageError(error.message.split(/\r?\n/).join(' '));
  }
  // parseArgs lets a later value silently replace an earlier one.
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') continue;
    if (!options[token.name]?.multiple && seen.has(token.name)) throw new UsageError(`--${token.name} was given more than once`);
    seen.add(token.name);
  }
  if (parsed.positionals.length < min) throw new UsageError(`expected at least ${min} argument(s), got ${parsed.positionals.length}`);
  if (parsed.positionals.length > max) throw new UsageError(`unexpected argument "${parsed.positionals[max]}"`);
  return { values: parsed.values, positionals: parsed.positionals };
}
