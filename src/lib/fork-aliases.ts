/**
 * Fork-only (Tailormade): keeps the tool names the fork used before it was rebased on
 * upstream. src/fork-aliases.json maps each old name to the upstream tool on the same
 * Graph operation. An alias is a copy of its target's endpoints.json entry under the old
 * name, so scopes, presets, apiVersion and the request it sends are the target's own.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ForkAliasFile {
  aliases: Record<string, string>;
}

export function loadForkAliases(
  file: string = path.join(__dirname, '..', 'fork-aliases.json')
): Record<string, string> {
  return (JSON.parse(readFileSync(file, 'utf8')) as ForkAliasFile).aliases;
}

/**
 * Appends one entry per alias, copied from its target with toolName set to the alias and
 * forkAliasOf naming the target. Throws when an alias already is a tool name or its target
 * is missing: a silently skipped alias is exactly the loss this file exists to prevent.
 */
export function withForkAliases<T extends { toolName: string; llmTip?: string }>(
  entries: T[],
  aliases: Record<string, string> = loadForkAliases()
): Array<T & { forkAliasOf?: string }> {
  const byName = new Map(entries.map((e) => [e.toolName, e]));
  const copies: Array<T & { forkAliasOf: string }> = [];
  for (const [alias, target] of Object.entries(aliases)) {
    if (byName.has(alias)) {
      throw new Error(`fork-aliases.json: ${alias} is already a tool in endpoints.json`);
    }
    const base = byName.get(target);
    if (!base) {
      throw new Error(`fork-aliases.json: ${alias} points to ${target}, which does not exist`);
    }
    const note = `Same tool as ${target}; this name is kept for existing prompts.`;
    copies.push({
      ...base,
      toolName: alias,
      forkAliasOf: target,
      llmTip: base.llmTip ? `${base.llmTip} ${note}` : note,
    });
  }
  return [...entries, ...copies];
}

/** Copies a generated operation under each alias, so the alias registers like its target. */
export function deriveForkAliasEndpoints<E extends { alias: string }>(
  configs: Array<{ toolName: string; forkAliasOf?: string; fixedBody?: unknown }>,
  generated: readonly E[],
  report: (message: string) => void
): E[] {
  const derived: E[] = [];
  for (const config of configs) {
    // A fixedBody alias is already copied by deriveFixedBodyEndpoints in graph-tools.ts
    if (!config.forkAliasOf || config.fixedBody) continue;
    const base = generated.find((t) => t.alias === config.forkAliasOf);
    if (!base) {
      report(
        `fork-aliases.json: ${config.toolName} points to ${config.forkAliasOf}, which has no generated operation; alias not registered`
      );
      continue;
    }
    derived.push({ ...base, alias: config.toolName });
  }
  return derived;
}
