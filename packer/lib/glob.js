/**
 * Self-contained POSIX-style glob matcher.
 *
 * No external dependency so the engine stays portable and the matching cost
 * stays under our control. Supports:
 *   - `*`  matches any run of characters except `/`
 *   - `?`  matches a single character except `/`
 *   - `**` matches zero or more path segments
 *   - `[abc]` / `[a-z]` / `[!abc]` character classes
 *   - `{a,b}` brace alternatives (nested)
 *   - leading `!` is handled by the rule layer, not here
 *
 * Patterns and candidate paths both use forward slashes.
 */

const escapeRegExp = value => value.replace(/[.+^${}()|[\]\\]/g, '\\$&');

/**
 * Expand brace alternatives into every concrete pattern they represent.
 * `src/{a,b}/{x,y}.js` -> four patterns. Patterns without braces return as-is.
 */
export const expandBraces = (pattern, out = []) => {
	const open = pattern.indexOf('{');
	if (open === -1) {
		out.push(pattern);
		return out;
	}

	// Find the matching closing brace (braces may nest).
	let depth = 0;
	let close = -1;
	for (let index = open; index < pattern.length; index++) {
		const char = pattern[index];
		if (char === '{') {
			depth++;
		} else if (char === '}') {
			depth--;
			if (depth === 0) {
				close = index;
				break;
			}
		}
	}

	// Unbalanced brace: treat literally.
	if (close === -1) {
		out.push(pattern);
		return out;
	}

	const prefix = pattern.slice(0, open);
	const suffix = pattern.slice(close + 1);
	const body = pattern.slice(open + 1, close);

	// Split top-level commas only.
	const alternatives = [];
	let current = '';
	let innerDepth = 0;
	for (const char of body) {
		if (char === '{') {
			innerDepth++;
		} else if (char === '}') {
			innerDepth--;
		}

		if (char === ',' && innerDepth === 0) {
			alternatives.push(current);
			current = '';
		} else {
			current += char;
		}
	}

	alternatives.push(current);

	// `{}` with no comma is not an alternative group in glob semantics; keep it literal.
	if (alternatives.length === 1) {
		out.push(pattern);
		return out;
	}

	for (const alternative of alternatives) {
		expandBraces(prefix + alternative + suffix, out);
	}

	return out;
};

const parseCharacterClass = (pattern, index) => {
	// Called with index pointing just after `[`.
	let source = '[';
	let cursor = index;

	if (pattern[cursor] === '!') {
		source = '[^';
		cursor++;
	} else if (pattern[cursor] === '^') {
		// Escape a leading literal `^` so it is not read as negation.
		source = '[\\^';
		cursor++;
	}

	// A leading `]` is a literal member of the class.
	if (pattern[cursor] === ']') {
		source += '\\]';
		cursor++;
	}

	while (cursor < pattern.length && pattern[cursor] !== ']') {
		const char = pattern[cursor];
		if (char === '\\') {
			source += '\\\\';
			cursor++;
			if (cursor < pattern.length) {
				source += escapeRegExp(pattern[cursor]);
			}
		} else {
			source += char;
	}
		cursor++;
	}

	if (cursor >= pattern.length) {
	// No closing bracket: the `[` was literal.
		return {source: '\\[', next: index};
	}

	source += ']';
	return {source, next: cursor + 1};
};

/**
 * Translate a single brace-free glob into an anchored RegExp.
 */
export const globToRegExp = pattern => {
	let source = '^';

	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index];

		if (char === '*') {
			if (pattern[index + 1] === '*') {
				// Globstar: consume the second `*` and an optional following `/`.
				index++;
				if (pattern[index + 1] === '/') {
					index++;
					source += '(?:.*/)?';
				} else {
					source += '.*';
				}
			} else {
				source += '[^/]*';
			}
		} else if (char === '?') {
			source += '[^/]';
		} else if (char === '[') {
			const parsed = parseCharacterClass(pattern, index + 1);
			source += parsed.source;
			index = parsed.next - 1;
		} else {
			source += escapeRegExp(char);
		}
	}

	source += '$';
	return new RegExp(source);
};

const compileOne = pattern => {
	const variants = expandBraces(pattern);
	return variants.map(variant => globToRegExp(variant));
};

/**
 * A reusable matcher over one or more glob patterns.
 * `match(path)` tests a relative, forward-slash path against every pattern.
 * `matchDirectoryPrefix(dir)` reports whether anything below `dir` can match,
 * which is what lets the traversal prune whole subtrees safely.
 */
export class GlobSet {
	constructor(patterns = []) {
		this.patterns = [...patterns];
		this._regExps = [];
		this._prefixes = [];

		for (const pattern of this.patterns) {
			for (const regExp of compileOne(pattern)) {
				this._regExps.push(regExp);
				this._prefixes.push(staticPrefix(pattern));
			}
		}
	}

	match(relativePath) {
		for (const regExp of this._regExps) {
			if (regExp.test(relativePath)) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether any pattern in this set can match a descendant of `dir`
	 * (or `dir` itself). Instead of treating `**` as a literal path, this
	 * inspects each compiled regex and checks reachability against both the
	 * directory and a representative deep path beneath it.
	 *
	 * `dir` is a relative, slash-separated path with no trailing slash
	 * ('' for the traversal root).
	 */
	matchSubtree(dir) {
		if (this._regExps.length === 0) {
			return false;
		}

		const probes = dir === ''
			? ['__probe__', '__probe__/__nested__']
			: [dir, `${dir}/__probe__`, `${dir}/__probe__/__nested__`];

		for (const regExp of this._regExps) {
			for (const probe of probes) {
				if (regExp.test(probe)) {
					return true;
				}
			}
		}

		// Patterns whose static prefix lives inside `dir` always reach it.
		const dirWithSlash = dir === '' ? '' : `${dir}/`;
		for (const prefix of this._prefixes) {
			if (dir === '' || prefix === dir || prefix.startsWith(dirWithSlash)) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether every possible descendant of `dir` is matched by this set.
	 *
	 * This is the *strong* property pruning requires: an exclude rule may only
	 * justify skipping a whole subtree when it cannot leave any file inside
	 * un-matched. A fixed-name pattern such as `src/b.js` reaches into `src`
	 * but does not cover `src/a.js`, so it returns false here. Recursive
	 * wildcards that can absorb arbitrary segments (e.g. `**` or `src/**`)
	 * return true.
	 */
	coversAllDescendants(dir) {
		if (this._regExps.length === 0) {
			return false;
		}

		// One representative path per depth; a universally-covering recursive
		// pattern matches every one of these.
		const probes = dir === ''
			? ['__p0__', '__p0__/__p1__', '__p0__/__p1__/__p2__']
			: [`${dir}/__p0__`, `${dir}/__p0__/__p1__`, `${dir}/__p0__/__p1__/__p2__`];

		return this._regExps.some(regExp => probes.every(probe => regExp.test(probe)));
	}

}

/**
 * Return the literal (non-wildcard) leading portion of a brace-free pattern.
 * Used for cheap subtree pruning decisions before paying for a regex test.
 */
export const staticPrefix = pattern => {
	let prefix = '';
	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index];
		if ('*?[]{}'.includes(char)) {
			break;
		}

		prefix += char;
	}

	// Trim to the last complete segment so the prefix always names a directory.
	const slash = prefix.lastIndexOf('/');
	return slash === -1 ? '' : prefix.slice(0, slash);
};

/**
 * Normalize a path to forward slashes and collapse redundant `./` segments.
 * The traversal already yields clean relative paths; this is a defensive helper
 * for patterns/results supplied by callers.
 */
export const toPosix = value => value
	.replaceAll('\\', '/')
	.replace(/\/\.\//g, '/')
	.replace(/^\.\//, '');
