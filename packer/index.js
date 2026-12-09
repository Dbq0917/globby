/**
 * Packer engine — public entry point.
 *
 * Guarantees:
 *   1. Single walk. Any number of configs are compiled into one ordered
 *      RuleSet before the tree is read, so the filesystem is traversed once.
 *   2. Strict ordering. Rules replay in config/line order; a later rule always
 *      overrides an earlier one for every path it matches.
 *   3. Determinism. The same inputs produce byte-identical, sorted path lists
 *      with no duplicates, run after run and machine after machine.
 *   4. Pluggable rule types. New kinds register via the PluginRegistry and are
 *      expanded before traversal; the core never special-cases them and built-in
 *      glob behavior is unaffected by registered plugins.
 */

import path from 'node:path';
import {createRegistry} from './lib/registry.js';
import {compileConfigs} from './lib/rule.js';
import {walk, walkSync, walkStream} from './lib/walker.js';
import {globPlugin} from './plugins/glob-plugin.js';
import {createGitignorePlugin} from './plugins/gitignore-plugin.js';

export {createRegistry} from './lib/registry.js';
export {compileConfigs, RuleSet, DECISION} from './lib/rule.js';
export {GlobSet, globToRegExp, expandBraces} from './lib/glob.js';
export {globPlugin} from './plugins/glob-plugin.js';
export {createGitignorePlugin} from './plugins/gitignore-plugin.js';
export {createSizePlugin} from './plugins/size-plugin.js';

const buildRuleSet = (configs, registry, root) => {
	const normalized = registry.expandAll(configs ?? [], {root});
	return compileConfigs(normalized);
};

const defaultRegistry = () => {
	const registry = createRegistry();
	registry.use(globPlugin);
	registry.use(createGitignorePlugin());
	return registry;
};

const resolveRoot = root => path.resolve(root ?? process.cwd());

export const pack = async (configs, options = {}) => {
	const root = resolveRoot(options.cwd);
	const registry = options.registry ?? defaultRegistry();
	const ruleSet = buildRuleSet(configs, registry, root);
	return walk(root, ruleSet, options);
};

export const packSync = (configs, options = {}) => {
	const root = resolveRoot(options.cwd);
	const registry = options.registry ?? defaultRegistry();
	const ruleSet = buildRuleSet(configs, registry, root);
	return walkSync(root, ruleSet, options);
};

export const packStream = (configs, options = {}) => {
	const root = resolveRoot(options.cwd);
	const registry = options.registry ?? defaultRegistry();
	const ruleSet = buildRuleSet(configs, registry, root);
	return walkStream(root, ruleSet, options);
};

/**
 * Decide a single relative path without walking the filesystem. Useful for
 * tests and for callers that already hold a file list.
 */
export const decidePath = (configs, relativePath, options = {}) => {
	const root = resolveRoot(options.cwd);
	const registry = options.registry ?? defaultRegistry();
	const ruleSet = buildRuleSet(configs, registry, root);
	return ruleSet.decide(relativePath, {path: relativePath, isFile: true});
};

const packer = {pack, packSync, packStream, decidePath, createRegistry, defaultRegistry};
export default packer;
