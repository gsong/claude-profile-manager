import { join, resolve } from "node:path";
import { isListed, type ProfileConfig } from "./config.ts";
import { CcpError } from "./errors.ts";

/**
 * Which profile a `claude` start runs under. `passthrough` means the caller
 * set CLAUDE_CONFIG_DIR to a directory that is no listed profile, so ccp
 * leaves the start alone.
 */
export type Resolution =
	| { kind: "profile"; name: string }
	| { kind: "passthrough" };

export interface ResolveInput {
	config: ProfileConfig;
	env: Record<string, string | undefined>;
	cwd: string;
	home: string;
}

/** Picks the profile: the set CLAUDE_CONFIG_DIR, then the longest binding, then this Mac's default. */
export function resolveProfile(input: ResolveInput): Resolution {
	const { config, env, cwd, home } = input;
	if (env.CLAUDE_CONFIG_DIR) {
		return fromConfigDir(env.CLAUDE_CONFIG_DIR, config, home);
	}
	const binding = longestBinding(config, cwd, home);
	if (binding === undefined) {
		checkDefaultListed(config);
		return { kind: "profile", name: config.default };
	}
	return listed(
		config,
		binding.name,
		`the binding for ~/${binding.dir} names profile '${binding.name}', which is not in config.toml`,
	);
}

/** Throws a CcpError naming the default, and the Mac that set it, when the config doesn't list it. */
export function checkDefaultListed(config: ProfileConfig): void {
	if (isListed(config, config.default)) return;
	const owner =
		config.defaultFrom === undefined
			? ""
			: ` for this Mac, [machines.${config.defaultFrom}],`;
	throw new CcpError(
		`the default profile '${config.default}'${owner} is not in config.toml`,
	);
}

/** The profile for work done in `dir`: its longest binding, or the default. */
export function profileForDir(
	config: ProfileConfig,
	dir: string,
	home: string,
): string {
	return longestBinding(config, dir, home)?.name ?? config.default;
}

/** The directory that holds one profile's login, history and plugins. */
export function profileDir(home: string, name: string): string {
	return join(home, ".claude-profiles", name);
}

function fromConfigDir(
	dir: string,
	config: ProfileConfig,
	home: string,
): Resolution {
	const name = Object.keys(config.profiles).find(
		(name) => profileDir(home, name) === resolve(dir),
	);
	return name === undefined
		? { kind: "passthrough" }
		: { kind: "profile", name };
}

/** `name` as a profile, or a CcpError with `unlisted` when the config lists no such profile. */
function listed(
	config: ProfileConfig,
	name: string,
	unlisted: string,
): Resolution {
	if (!isListed(config, name)) {
		throw new CcpError(unlisted);
	}
	return { kind: "profile", name };
}

function longestBinding(
	config: ProfileConfig,
	cwd: string,
	home: string,
): { dir: string; name: string } | undefined {
	let best: { dir: string; name: string; length: number } | undefined;
	for (const [dir, name] of Object.entries(config.bindings)) {
		const bound = resolve(home, dir);
		const covers = cwd === bound || cwd.startsWith(`${bound}/`);
		if (covers && bound.length > (best?.length ?? -1)) {
			best = { dir, name, length: bound.length };
		}
	}
	return best;
}
