/**
 * Plugin registry.
 *
 * The engine core only understands "a config that yields ordered rules". It
 * does not know about gitignore files, package.json fields, size limits, or
 * any future rule type. Each of those is a *plugin* registered here. Adding a
 * brand-new rule type means adding a plugin object and calling `use()` — no
 * edit to traversal, rule ordering, or matching code.
 *
 * A plugin:
 *   {
 *     name: string,
 *     // Optional: recognize a raw config block this plugin owns.
 *     supports(rawConfig): boolean,
 *     // Turn a recognized config into normalized rule entries (the same
 *     // shape compileConfig understands), preserving the block's order.
 *     compile(rawConfig, context): Array<string | RuleEntry>,
 *   }
 *
 * Plugins are pure and isolated: the registry hands them a context object
 * rather than engine internals, so a new plugin cannot change how existing
 * glob rules behave. Ordering is still owned exclusively by the rule layer.
 */

export class PluginRegistry {
	constructor() {
		this._plugins = new Map();
	}

	use(plugin) {
		if (!plugin || typeof plugin.name !== 'string' || typeof plugin.compile !== 'function') {
			throw new TypeError('A plugin needs a string `name` and a `compile(rawConfig, context)` function');
		}

		if (this._plugins.has(plugin.name)) {
			throw new Error(`Plugin "${plugin.name}" is already registered`);
		}

		this._plugins.set(plugin.name, plugin);
		return this;
	}

	unregister(name) {
		this._plugins.delete(name);
		return this;
	}
	get(name) {
		return this._plugins.get(name);
	}

	names() {
		return [...this._plugins.keys()];
	}

	/**
	 * Expand one raw config through the first plugin that supports it.
	 * Plain `{name, rules: [...]}` configs need no plugin and pass through.
	 * Returns a normalized config object consumable by compileConfig.
	 */
	expand(rawConfig, context) {
		// Native, plugin-free config shape. Always supported and always first
		// class, so built-in glob behavior never depends on any plugin.
		if (Array.isArray(rawConfig.rules)) {
			return {
				name: rawConfig.name ?? '<anonymous>',
				rules: rawConfig.rules,
			};
		}

		for (const plugin of this._plugins.values()) {
			if (typeof plugin.supports === 'function' && !plugin.supports(rawConfig)) {
				continue;
			}

			const rules = plugin.compile(rawConfig, context);
			if (!Array.isArray(rules)) {
				throw new TypeError(`Plugin "${plugin.name}" must return an array of rule entries`);
			}

			return {
				name: rawConfig.name ?? plugin.name,
				rules,
			};
		}

	throw new TypeError(`No registered plugin supports config: ${JSON.stringify(rawConfig)}`);
	}

	/**
	 * Expand every config in order. Plugin compilation happens once, up front,
	 * before the filesystem is ever walked.
	 */
	expandAll(rawConfigs, context) {
		return rawConfigs.map(config => this.expand(config, context));
	}
}

export const createRegistry = () => new PluginRegistry();
