/**
 * Rule layer.
 *
 * A *rule* is one ordered decision in the packaging pipeline. Rules are
 * compiled from configs strictly in declaration order: config N+1 is appended
 * after config N, and within a config the lines keep their file order. The
 * engine walks rules in that order for every path, so a later rule always has
 * the final say over an earlier one ("later wins" / override semantics).
 *
 * Rule kinds are not hard-coded here beyond the two every rule shares:
 *   - include: vote to add the path to the package
 *   - exclude: vote to remove the path from the package
 * New rule *types* arrive through the plugin registry (see plugins/), never by
 * editing this file.
 */

import {GlobSet, toPosix} from './glob.js';

export const DECISION = Object.freeze({
	INCLUDE: 'include',
	EXCLUDE: 'exclude',
	NO_MATCH: undefined,
});

/**
 * A compiled rule. `test(relativePath, entry)` returns DECISION.INCLUDE,
 * DECISION.EXCLUDE or undefined when the rule does not apply.
 * Subtree pruning is derived centrally in RuleSet#directoryIsExcluded rather
 * than stored on each rule, so it always follows the same ordered semantics.
 */
class GlobRule {
	constructor({type, patterns, source, order}) {
		this.type = type;
		this.globSet = new GlobSet(patterns);
		this.source = source;
		this.order = order;
	}

	test(relativePath) {
		return this.globSet.match(relativePath) ? this.type : DECISION.NO_MATCH;
	}
}

/**
 * A rule backed by plugin predicate logic rather than a glob. The plugin owns
 * the decision; the engine only guarantees ordering and determinism.
 */
class PredicateRule {
	constructor({type, predicate, source, order, prune}) {
		this.type = type;
		this.predicate = predicate;
		this.source = source;
		this.order = order;
		this._prune = prune;
	}

	test(relativePath, entry) {
		return this.predicate(relativePath, entry) ? this.type : DECISION.NO_MATCH;
	}
}

const NEGATION_PREFIX = '!';

const isNegated = pattern => pattern.startsWith(NEGATION_PREFIX);

/**
 * Compile one raw config into an ordered list of rules, continuing the global
 * `order` counter so relative ordering across configs is preserved exactly.
 *
 * A config is `{name, rules}` where each entry is either:
 *   - a glob string such as a positive `src` js pattern or a negated test pattern, or
 *   - `{type, patterns|match, ...}` produced by a plugin's compiler.
 */
export const compileConfig = (config, startOrder = 0) => {
	const rules = [];
	let order = startOrder;
	const source = config.name ?? '<anonymous>';

	for (const item of config.rules ?? []) {
		if (typeof item === 'string') {
			const negated = isNegated(item);
			const pattern = toPosix(negated ? item.slice(1) : item);
			rules.push(new GlobRule({
				type: negated ? DECISION.EXCLUDE : DECISION.INCLUDE,
				patterns: [pattern],
				source,
				order: order++,
			}));
			continue;
		}

		if (item.patterns) {
			rules.push(new GlobRule({
				type: item.type,
				patterns: item.patterns.map(toPosix),
				source: item.source ?? source,
				order: order++,
			}));
			continue;
		}

		if (typeof item.match === 'function') {
			rules.push(new PredicateRule({
				type: item.type,
				predicate: item.match,
				source: item.source ?? source,
				order: order++,
				prune: item.prune,
			}));
			continue;
		}

		throw new TypeError(`Unsupported rule entry in config "${source}": ${String(item)}`);
	}

	return {rules, nextOrder: order};
};

/**
 * Compile many configs in the exact order given. This is the single place that
 * knows about cross-config ordering, so callers cannot accidentally reorder.
 */
export const compileConfigs = (configs = []) => {
	const rules = [];
	let order = 0;
	for (const config of configs) {
		const compiled = compileConfig(config, order);
		rules.push(...compiled.rules);
		order = compiled.nextOrder;
	}

	return new RuleSet(rules);
};

/**
 * The ordered, immutable decision pipeline for one packaging run.
 */
export class RuleSet {
	constructor(rules) {
		// Defensive copy + enforce ordering invariant.
		this.rules = [...rules].sort((a, b) => a.order - b.order);
	}

	/**
	 * Resolve a single path by replaying every rule in order. The last matching
	 * rule wins; earlier decisions are simply overwritten. This is what makes
	 * "later config flips earlier config" exact and easy to reason about.
	 */
	decide(relativePath, entry) {
	let decision = false;

		for (const rule of this.rules) {
			const vote = rule.test(relativePath, entry);
			if (vote === DECISION.INCLUDE) {
				decision = true;
			} else if (vote === DECISION.EXCLUDE) {
				decision = false;
			}
		}

		return decision;
	}

	/**
	 * Determine whether a directory may be skipped entirely.
	 *
	 * A directory is prunable only when the *final* effective outcome for
	 * everything beneath it is exclusion. We replay the whole ordered pipeline
	 * and track two flags per rule:
	 *   - `excludeCovers`: an exclude rule can match the directory itself or
	 *     any descendant (e.g. a recursive `** / *.log` style pattern).
	 *   - `includeReaches`: an include rule can match something inside the dir.
	 * The directory is skipped only when, after the last rule, an exclude is in
	 * force and no later include can reach into the subtree to rescue a file.
	 * This mirrors decide() exactly, so pruning can never drop a wanted file.
	 */
	directoryIsExcluded(dir, entry) {
		let excludeInForce = false;
		let includeCanReach = false;

		for (const rule of this.rules) {
			if (rule.type === DECISION.EXCLUDE) {
				if (!this._excludeCoversDirectory(rule, dir, entry)) {
					continue;
				}

				excludeInForce = true;
				// A fresh exclude clears any earlier rescue for this subtree;
				// only a *later* include can re-open it.
				includeCanReach = false;
			} else if (rule.type === DECISION.INCLUDE) {
				if (!this._includeReachesDirectory(rule, dir, entry)) {
					continue;
				}

				excludeInForce = false;
				includeCanReach = true;
			}
		}

		return excludeInForce && !includeCanReach;
	}

	_excludeCoversDirectory(rule, dir, entry) {
		if (rule instanceof GlobRule) {
			// Safe pruning needs the strong property: the directory itself or
			// every descendant is covered, never just a few named files.
			return rule.globSet.match(dir) || rule.globSet.coversAllDescendants(dir);
		}

		if (rule.type === DECISION.EXCLUDE && typeof rule._prune === 'function') {
			return rule.coversDirectory(dir, entry);
		}

		// Predicate plugins cannot generally prove universal coverage, so never
		// prune a subtree based on them unless they supplied an explicit guard.
		return false;
	}

	_includeReachesDirectory(rule, dir, entry) {
		if (rule instanceof GlobRule) {
			// A rescue only needs to be able to match some file inside.
			return rule.globSet.match(dir) || rule.globSet.matchSubtree(dir);
		}

		// Predicate includes are assumed capable of rescuing files; do not prune.
		return true;
	}
}
