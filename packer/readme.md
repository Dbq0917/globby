# Packer Engine

Single-pass, ordered, pluggable file-selection engine for packaging. It picks
the files that belong in a package from a very large tree while honoring many
config files whose include/exclude rules override each other in order.

## The four guarantees

1. **One walk, not one per config.** Every config is compiled into a single
   ordered `RuleSet` before the filesystem is touched. The walker reads each
   directory once and evaluates every entry against that one rule set, so
   adding a twelfth config does not add a twelfth full-tree traversal.
2. **Strict ordering and override.** Rules are stored with a monotonic order
   (config order, then line order) and replayed in that order for every path.
   The last matching rule wins, so a later config can always flip a decision
   made by an earlier one. See `lib/rule.js`.
3. **Deterministic, exact output.** Traversal visits sorted directory entries
   and the result is sorted and de-duplicated, so the same inputs always
   produce the same path list, run after run. Pruning shares the exact rule
   semantics of per-file decisions, so it never drops a wanted file.
4. **Pluggable rule types, stable old behavior.** New rule kinds are plugins
   registered on a `PluginRegistry` and expanded before traversal. The core
   never special-cases a rule type, and a newly registered plugin cannot change
   the result of built-in glob rules it does not claim.

## Architecture

```
raw configs -> PluginRegistry.expandAll -> compileConfigs -> RuleSet
                                                               |
                                            +------------------+
                                            v
                       walker (single fs traversal + subtree pruning)
                                            |
                                            v
                          sorted, de-duplicated relative paths
```

- `lib/glob.js` — dependency-free glob matcher (`*`, `?`, `**`, character
  classes, braces) plus the subtree-reachability analysis used for pruning.
- `lib/rule.js` — ordered rule pipeline. `decide()` is the authoritative
  per-file decision; `directoryIsExcluded()` is the pruning decision, derived
  from the same ordered rules.
- `lib/registry.js` — plugin registry and config expansion.
- `lib/walker.js` — sync, async and streaming single-pass traversal.
- `plugins/` — built-in rule kinds: glob blocks, gitignore-style files, and a
  size/attribute predicate, each added without touching the core.

## Why pruning is safe

A directory is skipped only when an **exclude** rule provably covers every
descendant and no **later** include rule can reach into the subtree. A
fixed-name exclude such as `!src/b.js` reaches `src` but does not cover
`src/a.js`, so it never prunes the directory. A recursive exclude such as
`!build/**` can prune, unless a later include (e.g. `build/out/keep.js`)
reaches inside it. The strong/weak distinction lives in
`GlobSet.coversAllDescendants` versus `GlobSet.matchSubtree`.

## Usage

```js
import {pack, packSync} from './index.js';

const configs = [
	{name: 'base', rules: ['src/**/*.js', '!**/*.test.js']},
	// A later config can re-include something an earlier one excluded.
	{name: 'rescue', rules: ['src/special/keep.test.js']},
];

const files = packSync(configs, {cwd: '/project'});
// Async and streaming variants share identical semantics:
//   await pack(configs, options)
//   for await (const file of packStream(configs, options)) { ... }
```

Gitignore-style and other plugin configs are just more config blocks:

```js
const withIgnore = [
	{name: 'all', rules: ['**']},
	{kind: 'gitignore', ignoreFiles: ['.gitignore', '.npmignore']},
	{kind: 'size', maxBytes: 5 * 1024 * 1024},
];
```

## Adding a new rule type without changing the core

Implement the small plugin contract and register it. The engine only ever sees
the rule entries you return; ordering and determinism stay centralized.

```js
import {createRegistry, globPlugin} from './index.js';

const tagPlugin = {
	name: 'tags',
	supports: config => config.kind === 'tags',
	compile(config) {
		return [{
			type: config.block ? 'exclude' : 'include',
			match: relativePath => relativePath.endsWith(config.suffix),
		}];
	},
};

const registry = createRegistry().use(globPlugin).use(tagPlugin);
const files = packSync(configs, {cwd: '/project', registry});
```

A plugin must:

- have a unique string `name` and a `compile(rawConfig, context)` function;
- optionally declare `supports(rawConfig)` to claim config blocks;
- return an array of glob strings, pattern entries, or predicate entries;
- stay pure — it receives a context (`{root}`), never engine internals.

Built-in glob configs (`{name, rules}`) need no plugin, so registering extra
plugins cannot alter their results.

## Benchmark

`bench/bench.js` builds a synthetic tree and compares the engine against a
naive baseline that re-walks the whole tree once per config, asserting both
produce identical output. `bench/run-isolated.js` runs each strategy in its own
process for a fair peak-RSS comparison.

```sh
FILE_COUNT=300000 node --expose-gc bench/run-isolated.js
```

Representative result on 300,000 files with twelve ordered configs:

| Strategy | Time | Peak RSS | Files |
| --- | --- | --- | --- |
| Naive (12 re-walks) | ~5.9 s | ~480 MB | 191,975 |
| Packer (1 walk) | ~0.45 s | ~120 MB | 191,975 |

Output is byte-identical between the two. The single-pass engine is roughly an
order of magnitude faster while using about a quarter of the baseline memory,
comfortably inside the "no more than 1.5x current memory" budget.

## Tests

```sh
node --test test/engine.test.js
```
