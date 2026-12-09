/**
 * Built-in glob plugin.
 *
 * This is deliberately thin: glob strings are already a native rule shape, so
 * the plugin mostly demonstrates the extension contract and supports an
 * explicit `{kind: 'glob', include: [...], exclude: [...]}` config block.
 * It exists as a plugin (not core code) to prove the core stays agnostic.
 */
export const globPlugin = {
	name: 'glob',

	supports(config) {
		return config?.kind === 'glob'
			|| Array.isArray(config?.include)
			|| Array.isArray(config?.exclude);
	},

	compile(config) {
		const rules = [];

		// Include first, then exclude within the same block, preserving the
		// block's own ordering when an explicit `rules` array is not used.
		for (const pattern of config.include ?? []) {
			rules.push(pattern);
		}

		for (const pattern of config.exclude ?? []) {
			rules.push(pattern.startsWith('!') ? pattern : `!${pattern}`);
		}

		return rules;
	},
};

export default globPlugin;
