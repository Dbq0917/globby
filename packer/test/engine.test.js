import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
	pack,
	packSync,
	packStream,
	decidePath,
	createRegistry,
	globPlugin,
	createGitignorePlugin,
	createSizePlugin,
	GlobSet,
	expandBraces,
} from '../index.js';

const makeTree = (files, root = fs.mkdtempSync(path.join(os.tmpdir(), 'packer-'))) => {
	for (const file of files) {
		const absolute = path.join(root, file);
		fs.mkdirSync(path.dirname(absolute), {recursive: true});
		fs.writeFileSync(absolute, '');
	}

	return root;
};

test('positive and negated glob rules within one config', () => {
	const root = makeTree([
		'src/a.js',
		'src/b.test.js',
		'src/sub/c.js',
		'src/sub/d.test.js',
		'readme.md',
	]);

	const result = packSync([
		{name: 'base', rules: ['src/**/*.js', '!**/*.test.js']},
	], {cwd: root});

	assert.deepEqual(result, ['src/a.js', 'src/sub/c.js']);
});

test('later config overrides an earlier exclusion (strict ordering)', () => {
	const root = makeTree([
		'src/a.js',
		'src/b.test.js',
		'src/sub/d.test.js',
	]);

	const result = packSync([
		{name: 'base', rules: ['src/**/*.js', '!**/*.test.js']},
		{name: 'rescue', rules: ['src/sub/d.test.js']},
	], {cwd: root});

	assert.deepEqual(result, ['src/a.js', 'src/sub/d.test.js']);
});

test('a later exclude overrides an earlier include', () => {
	const root = makeTree(['src/a.js', 'src/b.js', 'src/c.js']);

	const result = packSync([
		{name: 'all', rules: ['src/**']},
		{name: 'drop', rules: ['!src/b.js']},
	], {cwd: root});

	assert.deepEqual(result, ['src/a.js', 'src/c.js']);
});

test('negation-only config excludes nothing wanted by default requires explicit include', () => {
	// Without any include rule, nothing is selected — excludes can only remove.
	const root = makeTree(['a.js', 'b.test.js']);
	const result = packSync([{name: 'only-neg', rules: ['!**/*.test.js']}], {cwd: root});
	assert.deepEqual(result, []);
});

test('deterministic, duplicate-free, sorted output across repeated runs', () => {
	const files = [];
	for (let index = 0; index < 200; index++) {
		files.push(`d${index % 7}/f${index}.js`);
	}

	const root = makeTree(files);
	const configs = [{name: 'all', rules: ['**/*.js']}];

	const first = packSync(configs, {cwd: root});
	const second = packSync(configs, {cwd: root});

	assert.deepEqual(first, second);
	assert.equal(new Set(first).size, first.length, 'no duplicates');
	assert.deepEqual(first, [...first].sort());
});

test('pruning never drops files that a later include can rescue', () => {
	const root = makeTree([
		'build/out/a.js',
		'build/out/keep.js',
		'build/out/nested/b.js',
	]);

	// First config excludes the whole build dir; second re-includes one file.
	const result = packSync([
		{name: 'drop-build', rules: ['**/*.js', '!build/**']},
		{name: 'rescue', rules: ['build/out/keep.js']},
	], {cwd: root});

	assert.ok(result.includes('build/out/keep.js'));
	assert.ok(!result.includes('build/out/a.js'));
	assert.ok(!result.includes('build/out/nested/b.js'));
});

test('glob character classes, braces and single-segment stars', () => {
	const glob = new GlobSet(['src/{a,b}/f?.js', 'test/[!x]*.js']);
	assert.ok(glob.match('src/a/f1.js'));
	assert.ok(glob.match('src/b/fz.js'));
	assert.ok(!glob.match('src/c/f1.js'));
	assert.ok(glob.match('test/run.js'));
	assert.ok(!glob.match('test/xrun.js'));
});

test('expandBraces enumerates alternatives', () => {
	assert.deepEqual(
		expandBraces('src/{a,b}/{x,y}.js').sort(),
		['src/a/x.js', 'src/a/y.js', 'src/b/x.js', 'src/b/y.js'],
	);
});

test('gitignore-style plugin rebases patterns and honors negation', () => {
	const root = makeTree([
		'app/a.js',
		'app/b.log',
		'app/sub/c.log',
		'app/sub/keep.log',
		'sub/keep.log',
	]);
	// `*.log` is a bare name (matches at any depth); `!sub/keep.log` is anchored
	// to the ignore file's directory per gitignore semantics.
	fs.writeFileSync(path.join(root, '.gitignore'), '*.log\n!sub/keep.log\n');

	const registry = createRegistry().use(globPlugin).use(createGitignorePlugin());
	const result = packSync([
		{name: 'all', rules: ['**']},
		{kind: 'gitignore', ignoreFiles: ['.gitignore']},
	], {cwd: root, registry});

	assert.ok(result.includes('app/a.js'));
	assert.ok(!result.includes('app/b.log'));
	assert.ok(!result.includes('app/sub/c.log'));
	assert.ok(!result.includes('app/sub/keep.log'));
	// The anchored negation rescues the file at its exact, root-relative path.
	assert.ok(result.includes('sub/keep.log'));
});

test('nested ignore file rebases bare and anchored patterns onto its directory', () => {
	const root = makeTree([
		'app/a.js',
		'app/x.tmp',
		'app/nested/y.tmp',
		'app/nested/keep.tmp',
	]);
	fs.writeFileSync(
		path.join(root, 'app', '.gitignore'),
		'*.tmp\n!nested/keep.tmp\n',
	);

	const registry = createRegistry().use(globPlugin).use(createGitignorePlugin());
	const result = packSync([
		{name: 'all', rules: ['**']},
		{kind: 'gitignore', ignoreFiles: ['app/.gitignore']},
	], {cwd: root, registry});

	assert.ok(result.includes('app/a.js'));
	assert.ok(!result.includes('app/x.tmp'));
	assert.ok(!result.includes('app/nested/y.tmp'));
	assert.ok(result.includes('app/nested/keep.tmp'));
});

test('size plugin excludes by byte size without core changes', () => {
	const root = makeTree(['small.js', 'big.js']);
	fs.writeFileSync(path.join(root, 'small.js'), 'x');
	fs.writeFileSync(path.join(root, 'big.js'), 'x'.repeat(100));

	const registry = createRegistry().use(globPlugin).use(createSizePlugin());
	const result = packSync([
		{name: 'all', rules: ['**/*.js']},
		{kind: 'size', maxBytes: 10},
	], {cwd: root, registry});

	assert.deepEqual(result, ['small.js']);
});

test('registering a new plugin does not change built-in glob results', () => {
	const root = makeTree(['src/a.js', 'src/b.test.js']);
	const configs = [{name: 'base', rules: ['src/**/*.js', '!**/*.test.js']}];

	const before = packSync(configs, {cwd: root});

	const customPlugin = {
		name: 'custom-tags',
		supports: config => config.kind === 'tags',
		compile: () => [],
	};
	const registry = createRegistry().use(globPlugin).use(customPlugin);
	const after = packSync(configs, {cwd: root, registry});

	assert.deepEqual(before, after);
	assert.deepEqual(after, ['src/a.js']);
});

test('plugin cannot be registered twice', () => {
	const registry = createRegistry();
	registry.use(globPlugin);
	assert.throws(() => registry.use(globPlugin), /already registered/);
});

test('decidePath replays rules without touching the filesystem tree', () => {
	const configs = [
		{name: 'base', rules: ['src/**', '!**/*.test.js']},
		{name: 'rescue', rules: ['src/x.test.js']},
	];

	assert.equal(decidePath(configs, 'src/a.js'), true);
	assert.equal(decidePath(configs, 'src/a.test.js'), false);
	assert.equal(decidePath(configs, 'src/x.test.js'), true);
});

test('async and stream paths match sync path exactly', async () => {
	const files = [];
	for (let index = 0; index < 100; index++) {
		files.push(`dir${index % 5}/file${index}.js`);
		files.push(`dir${index % 5}/file${index}.test.js`);
	}

	const root = makeTree(files);
	const configs = [{name: 'base', rules: ['**/*.js', '!**/*.test.js']}];

	const syncResult = packSync(configs, {cwd: root});
	const asyncResult = await pack(configs, {cwd: root});
	const streamed = [];
	for await (const item of packStream(configs, {cwd: root})) {
		streamed.push(item);
	}

	assert.deepEqual(asyncResult, syncResult);
	assert.deepEqual([...streamed].sort(), syncResult);
});

test('explicit glob plugin block with include/exclude arrays', () => {
	const root = makeTree(['a.js', 'b.js', 'c.txt']);
	const registry = createRegistry().use(globPlugin);
	const result = packSync([
		{kind: 'glob', include: ['**/*.js'], exclude: ['b.js']},
	], {cwd: root, registry});

	assert.deepEqual(result, ['a.js']);
});
