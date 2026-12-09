export type Decision = 'include' | 'exclude';

export interface Entry {
	path: string;
	name: string;
	isDirectory: boolean;
	isFile: boolean;
	isSymbolicLink: boolean;
}

/** A raw glob string ("src/**\/*.js") or negation ("!**\/*.test.js"). */
export type GlobString = string;

export interface PredicateRuleEntry {
	type: Decision;
	match: (relativePath: string, entry: Entry) => boolean;
	/** Optional guard proving every descendant of a directory is excluded. */
	prune?: (relativeDir: string, entry: Entry) => boolean;
	source?: string;
}

export interface PatternRuleEntry {
	type: Decision;
	patterns: string[];
	source?: string;
}

export type RuleEntry = GlobString | PredicateRuleEntry | PatternRuleEntry;

export interface NativeConfig {
	name?: string;
	rules: RuleEntry[];
}

export interface PluginCompileContext {
	root: string;
}

export interface Plugin<RawConfig = unknown> {
	name: string;
	supports?: (rawConfig: RawConfig) => boolean;
	compile: (rawConfig: RawConfig, context: PluginCompileContext) => RuleEntry[];
}

export interface PackOptions {
	cwd?: string;
	registry?: PluginRegistry;
	includeDirectories?: boolean;
	followSymlinks?: boolean;
	suppressErrors?: boolean;
	concurrency?: number;
}

export class PluginRegistry {
	use(plugin: Plugin): this;
	unregister(name: string): this;
	get(name: string): Plugin | undefined;
	names(): string[];
	expand(rawConfig: unknown, context: PluginCompileContext): NativeConfig;
	expandAll(rawConfigs: unknown[], context: PluginCompileContext): NativeConfig[];
}

export class RuleSet {
	decide(relativePath: string, entry?: Partial<Entry>): boolean;
	directoryIsExcluded(relativeDir: string, entry?: Partial<Entry>): boolean;
}

export class GlobSet {
	constructor(patterns?: string[]);
	match(relativePath: string): boolean;
	matchSubtree(dir: string): boolean;
	coversAllDescendants(dir: string): boolean;
}

export function createRegistry(): PluginRegistry;
export function pack(configs: unknown[], options?: PackOptions): Promise<string[]>;
export function packSync(configs: unknown[], options?: PackOptions): string[];
export function packStream(configs: unknown[], options?: PackOptions): AsyncGenerator<string>;
export function decidePath(configs: unknown[], relativePath: string, options?: PackOptions): boolean;

declare const _default: {
	pack: typeof pack;
	packSync: typeof packSync;
	packStream: typeof packStream;
	decidePath: typeof decidePath;
	createRegistry: typeof createRegistry;
};
export default _default;
