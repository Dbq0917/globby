/**
 * Gitignore-style plugin.
 *
 * Reads one or more ignore files (`.gitignore`, `.npmignore`, custom formats
 * sharing the same syntax) and turns their lines into ordered glob rules,
 * rebasing each pattern onto the directory that declared it. Because the
 * output is ordinary include/exclude rule entries, ordering and "later wins"
 * semantics are still enforced centrally — this plugin only parses syntax.
 *
 * Negation lines (`!foo`) become include rules so a later line can re-include
 * something an earlier line (or earlier config) excluded.
 */
import fs from 'node:fs';
import path from 'node:path';
import {DECISION} from '../lib/rule.js';

const readLines = (filePath, fsImpl) => {
	const read = fsImpl?.readFileSync ?? fs.readFileSync;
	let content;
	try {
		content = read(filePath, 'utf8');
	} catch {
		return [];
	}

	return content
		.split(/\r?\n/)
		.map(line => line.replace(/^\uFEFF/u, '').trimEnd())
		.filter(line => line && !line.startsWith('#'));
};

/**
 * Rebase a gitignore pattern relative to the directory of its ignore file.
 * Mirrors the core gitignore anchoring rules without taking a dependency.
 */
const rebase = (line, baseDir) => {
	const negated = line.startsWith('!');
	let body = negated ? line.slice(1) : line;

	if (body.startsWith('./')) {
		body = body.slice(2);
	}

	const directoryOnly = body.endsWith('/');
	if (directoryOnly) {
		body = body.slice(0, -1);
	}

	const hasSlash = body.includes('/');
	let pattern;

	if (body.startsWith('/')) {
		// Anchored to the ignore file's directory.
		pattern = path.posix.join(baseDir, body.slice(1));
	} else if (!hasSlash) {
		// Bare name: may appear at any depth.
		pattern = path.posix.join(baseDir, '**', body);
	} else {
		// A relative path with separators is anchored to the ignore file's
		// directory, so `sub/keep.log` resolves to `<base>/sub/keep.log`.
		pattern = path.posix.join(baseDir, body);
	}

	if (directoryOnly) {
		pattern = `${pattern}/**`;
	}

	return {negated, pattern};
};

export const createGitignorePlugin = ({fs: fsImpl} = {}) => ({
	name: 'gitignore',

	supports(config) {
		return config?.kind === 'gitignore'
			|| Array.isArray(config?.ignoreFiles);
	},

	compile(config, context = {}) {
		const root = context.root ?? process.cwd();
		const rules = [];

		for (const ignoreFile of config.ignoreFiles ?? []) {
			const absoluteFile = path.isAbsolute(ignoreFile) ? ignoreFile : path.join(root, ignoreFile);
			const relativeDir = path.relative(root, path.dirname(absoluteFile));
			const segments = relativeDir ? relativeDir.split(path.sep).filter(Boolean) : [];
			const baseDir = segments.length > 0 ? path.posix.join(...segments) : '';

			for (const line of readLines(absoluteFile, fsImpl)) {
				const {negated, pattern} = rebase(line, baseDir);
				rules.push({
					type: negated ? DECISION.INCLUDE : DECISION.EXCLUDE,
					patterns: [pattern],
					source: ignoreFile,
				});
			}
		}

		return rules;
	},
});

export default createGitignorePlugin;
