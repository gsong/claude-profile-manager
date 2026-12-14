import { join } from "node:path";
import { CcpError } from "./errors.ts";

/** One profile's account and how to show it. */
export interface ProfileEntry {
	org: string;
	label: string;
	color?: string;
}

/** The parsed `config.toml` from the profile config. */
export interface ProfileConfig {
	/**
	 * The default profile on this Mac: its `[machines.<name>]` default when it
	 * has one, or else the top-level `default`.
	 */
	default: string;
	/** The Mac whose `[machines.<name>]` table set `default`, if one did. */
	defaultFrom?: string;
	profiles: Record<string, ProfileEntry>;
	/** Directory, relative to home, mapped to a profile name. */
	bindings: Record<string, string>;
	/** Items in ~/.claude, beyond the standard ones, that every profile links. */
	shared?: string[];
	/** Directory, relative to home, mapped to where its records moved. */
	moves?: Record<string, Move>;
}

/** Where one directory's records went: a path, relative to home, in one profile. */
export interface Move {
	to: string;
	profile: string;
}

/** Whether the config lists profile `name`. Object property names like `constructor` don't count. */
export function isListed(config: ProfileConfig, name: string): boolean {
	return Object.hasOwn(config.profiles, name);
}

/** The profile config directory, a clone of the private repo. */
export function profileConfigDir(home: string): string {
	return join(home, ".config", "claude-profiles");
}

/**
 * Reads and checks `config.toml` from the profile config, with this Mac's
 * default in place of the top-level one. `machineName` gives this Mac's name;
 * it runs only when the config has a `[machines]` table.
 */
export async function loadConfig(
	home: string,
	machineName: () => string,
): Promise<ProfileConfig> {
	const path = join(profileConfigDir(home), "config.toml");
	const file = Bun.file(path);
	if (!(await file.exists())) {
		throw new CcpError(`no profile config at ${path}`);
	}
	let raw: Partial<ProfileConfig> & {
		machines?: unknown;
	};
	try {
		raw = Bun.TOML.parse(await file.text()) as typeof raw;
	} catch (error) {
		throw new CcpError(`can't parse ${path}: ${(error as Error).message}`);
	}
	const config: ProfileConfig = {
		default: raw.default ?? "",
		profiles: raw.profiles ?? {},
		bindings: raw.bindings ?? {},
		shared: raw.shared ?? [],
		moves: raw.moves ?? {},
	};
	return raw.machines === undefined
		? config
		: withMachineDefault(config, raw.machines, machineName());
}

/** `config` with `machine`'s default, when `machines` gives it one. */
function withMachineDefault(
	config: ProfileConfig,
	machines: unknown,
	machine: string,
): ProfileConfig {
	if (!isTable(machines)) throw new CcpError("[machines] must be a table");
	if (!Object.hasOwn(machines, machine)) return config;
	const entry = machines[machine];
	if (!isTable(entry)) {
		throw new CcpError(
			`[machines.${machine}] must be a table with a default profile name`,
		);
	}
	if (entry.default === undefined) return config;
	if (typeof entry.default !== "string") {
		throw new CcpError(`[machines.${machine}] default must be a profile name`);
	}
	return { ...config, default: entry.default, defaultFrom: machine };
}

/** Whether `value` is a TOML table: a plain object, not an array or a scalar. */
function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
