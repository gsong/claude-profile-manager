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
	default: string;
	profiles: Record<string, ProfileEntry>;
	/** Directory, relative to home, mapped to a profile name. */
	bindings: Record<string, string>;
	/** Items in ~/.claude, beyond the standard ones, that every profile links. */
	shared?: string[];
}

/** Whether the config lists profile `name`. Object property names like `constructor` don't count. */
export function isListed(config: ProfileConfig, name: string): boolean {
	return Object.hasOwn(config.profiles, name);
}

/** The profile config directory, a clone of the private repo. */
export function profileConfigDir(home: string): string {
	return join(home, ".config", "claude-profiles");
}

/** Reads and checks `config.toml` from the profile config. */
export async function loadConfig(home: string): Promise<ProfileConfig> {
	const path = join(profileConfigDir(home), "config.toml");
	const file = Bun.file(path);
	if (!(await file.exists())) {
		throw new CcpError(`no profile config at ${path}`);
	}
	let raw: Partial<ProfileConfig>;
	try {
		raw = Bun.TOML.parse(await file.text()) as Partial<ProfileConfig>;
	} catch (error) {
		throw new CcpError(`can't parse ${path}: ${(error as Error).message}`);
	}
	return {
		default: raw.default ?? "",
		profiles: raw.profiles ?? {},
		bindings: raw.bindings ?? {},
		shared: raw.shared ?? [],
	};
}
