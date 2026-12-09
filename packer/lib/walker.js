/**
 * Single-pass filesystem walker.
 *
 * The whole tree is read exactly once regardless of how many configs feed the
 * run: all configs are compiled up front into one ordered RuleSet, then each
 * discovered entry is evaluated against that single RuleSet. There is no
 * per-config re-walk and no repeated directory enumeration.
 *
 * Directory pruning is driven by RuleSet#directoryIsExcluded, which already
 * accounts for later include rules, so skipping a subtree can never drop a
 * file that the authoritative per-file decision would keep.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const SEP = '/';

const joinPosix = (parent, name) => (parent === '' ? name : `${parent}${SEP}${name}`);

const makeEntry = (dirent, relativePath) => ({
	path: relativePath,
	name: dirent.name,
	isDirectory: dirent.isDirectory(),
	isFile: dirent.isFile(),
	isSymbolicLink: dirent.isSymbolicLink(),
});

/**
 * Synchronous single-pass walk. Returns selected relative paths.
 */
export const walkSync = (root, ruleSet, options = {}) => {
	const selected = [];
	const includeDirectories = options.includeDirectories === true;
	const followSymlinks = options.followSymlinks === true;

	const visit = (absoluteDir, relativeDir) => {
		let dirents;
		try {
			dirents = fs.readdirSync(absoluteDir, {withFileTypes: true});
		} catch (error) {
			if (options.suppressErrors) {
				return;
			}

			throw error;
		}

		// Deterministic traversal order; the final result is also sorted later.
		dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

		for (const dirent of dirents) {
			const relativePath = joinPosix(relativeDir, dirent.name);
			const absolutePath = path.join(absoluteDir, dirent.name);
			const entry = makeEntry(dirent, relativePath);

			if (dirent.isDirectory() || (followSymlinks && isSymlinkDirectorySync(absolutePath, dirent))) {
				entry.isDirectory = true;

				if (ruleSet.directoryIsExcluded(relativePath, entry)) {
					continue;
				}

				if (includeDirectories && ruleSet.decide(relativePath, entry)) {
					selected.push(relativePath);
				}

				visit(absolutePath, relativePath);
				continue;
			}

			if (!dirent.isFile()) {
				continue;
			}

			if (ruleSet.decide(relativePath, entry)) {
				selected.push(relativePath);
			}
		}
	};

	visit(root, '');
	selected.sort();
	return selected;
};

const isSymlinkDirectorySync = (absolutePath, dirent) => {
	if (!dirent.isSymbolicLink()) {
		return false;
	}

	try {
		return fs.statSync(absolutePath).isDirectory();
	} catch {
		return false;
	}
};

/**
 * Asynchronous single-pass walk. Directory reads are batched with an
 * adjustable concurrency cap so IO stays saturated without unbounded memory.
 */
export const walk = async (root, ruleSet, options = {}) => {
	const selected = [];
	const includeDirectories = options.includeDirectories === true;
	const followSymlinks = options.followSymlinks === true;
	const concurrency = options.concurrency ?? 64;

	let inFlight = 0;
	const waiters = [];

	const acquireSlot = () => {
		if (inFlight < concurrency) {
			inFlight++;
			return;
		}

		return new Promise(resolve => {
			waiters.push(resolve);
		}).then(() => {
			inFlight++;
		});
	};

	const releaseSlot = () => {
		inFlight--;
		const next = waiters.shift();
		if (next) {
			next();
		}
	};

	const visit = async (absoluteDir, relativeDir) => {
		await acquireSlot();
		let dirents;
		try {
			dirents = await fsp.readdir(absoluteDir, {withFileTypes: true});
		} catch (error) {
			releaseSlot();
			if (!options.suppressErrors) {
				throw error;
			}

			return;
		}

		releaseSlot();
		dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

		const childVisits = [];
		for (const dirent of dirents) {
			const relativePath = joinPosix(relativeDir, dirent.name);
			const absolutePath = path.join(absoluteDir, dirent.name);
			const entry = makeEntry(dirent, relativePath);

			if (dirent.isDirectory()) {
				if (ruleSet.directoryIsExcluded(relativePath, entry)) {
					continue;
				}

				if (includeDirectories && ruleSet.decide(relativePath, entry)) {
					selected.push(relativePath);
				}

				childVisits.push(visit(absolutePath, relativePath));
				continue;
			}

			if (dirent.isSymbolicLink() && followSymlinks) {
				const isDir = await isSymlinkDirectory(absolutePath);
				if (isDir) {
					entry.isDirectory = true;
					if (!ruleSet.directoryIsExcluded(relativePath, entry)) {
						childVisits.push(visit(absolutePath, relativePath));
					}

					continue;
				}
			}

			if (!dirent.isFile()) {
				continue;
			}

			if (ruleSet.decide(relativePath, entry)) {
				selected.push(relativePath);
			}
		}

		await Promise.all(childVisits);
	};

	await visit(root, '');
	selected.sort();
	return selected;
};

const isSymlinkDirectory = async absolutePath => {
	try {
		return (await fsp.stat(absolutePath)).isDirectory();
	} catch {
		return false;
	}
};

/**
 * Streaming variant: emits selected paths as soon as they are decided while
 * still only walking the tree once. Backpressure is provided by the async
 * iterator's `next()` calls.
 */
export async function* walkStream(root, ruleSet, options = {}) {
	const includeDirectories = options.includeDirectories === true;
	const followSymlinks = options.followSymlinks === true;
	const pending = [];

	const queue = [{absoluteDir: root, relativeDir: ''}];

	while (queue.length > 0) {
		const {absoluteDir, relativeDir} = queue.shift();

		let dirents;
		try {
			dirents = await fsp.readdir(absoluteDir, {withFileTypes: true});
		} catch (error) {
			if (!options.suppressErrors) {
				throw error;
			}

			continue;
		}

		dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

		// Depth-first, reverse-push so the smallest name is processed first.
		for (let index = dirents.length - 1; index >= 0; index--) {
			const dirent = dirents[index];
			const relativePath = joinPosix(relativeDir, dirent.name);
			const absolutePath = path.join(absoluteDir, dirent.name);
			const entry = makeEntry(dirent, relativePath);

			if (dirent.isDirectory() || (followSymlinks && dirent.isSymbolicLink() && await isSymlinkDirectory(absolutePath))) {
				entry.isDirectory = true;
				if (ruleSet.directoryIsExcluded(relativePath, entry)) {
					continue;
				}

				if (includeDirectories && ruleSet.decide(relativePath, entry)) {
					pending.push(relativePath);
				}

				queue.push({absoluteDir: absolutePath, relativeDir: relativePath});
				continue;
			}

			if (dirent.isFile() && ruleSet.decide(relativePath, entry)) {
				pending.push(relativePath);
			}
		}

		while (pending.length > 0) {
			yield pending.shift();
		}
	}
}
