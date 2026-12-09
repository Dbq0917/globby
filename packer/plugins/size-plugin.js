/**
 * Size / attribute plugin — an example of a rule type that cannot be expressed
 * as a glob, added entirely outside the engine core.
 *
 * Config shape:
 *   {
 *     kind: 'size',
 *     maxBytes?: number,   // exclude files larger than this
 *     minBytes?: number,   // exclude files smaller than this
 *   }
 *
 * The plugin emits predicate rule entries. The engine never learns what "size"
 * means; it only guarantees the rule runs at its correct position in the order.
 */
import fs from 'node:fs';
import path from 'node:path';
import {DECISION} from '../lib/rule.js';

const statOf = (root, relativePath) => {
	try {
		return fs.statSync(path.join(root, relativePath));
	} catch {
		return undefined;
	}
};

export const createSizePlugin = ({fs: fsImpl = fs} = {}) => ({
	name: 'size',

	supports(config) {
		return config?.kind === 'size'
			&& (typeof config.maxBytes === 'number' || typeof config.minBytes === 'number');
	},

	compile(config, context = {}) {
		const root = context.root ?? process.cwd();
		const {maxBytes, minBytes} = config;

		return [{
			type: DECISION.EXCLUDE,
			source: config.name ?? 'size',
			// Predicate rules are not prunable by default (size is per-file),
			// so no `prune` is supplied and directories are never skipped.
			match(relativePath, entry) {
				if (entry?.isDirectory) {
					return false;
				}

				const stats = statOf(root, relativePath)
					?? (fsImpl.statSync ? safeStat(fsImpl, path.join(root, relativePath)) : undefined);
				if (!stats) {
					return false;
				}

				if (typeof maxBytes === 'number' && stats.size > maxBytes) {
					return true;
				}

				if (typeof minBytes === 'number' && stats.size < minBytes) {
					return true;
				}

				return false;
			},
		}];
	},
});

const safeStat = (fsImpl, absolutePath) => {
	try {
		return fsImpl.statSync(absolutePath);
	} catch {
		return undefined;
	}
};

export default createSizePlugin;
