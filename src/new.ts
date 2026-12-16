import { lstat, mkdir, readlink, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isListed, loadConfig } from "./config.ts";
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";
import { homeOf } from "./launch.ts";
import { profileDir } from "./resolve.ts";

/**
 * The Claude Code items every profile shares from ~/.claude. A profile's
 * config.toml `shared` list adds more.
 */
const standardShared = [
	"CLAUDE.md",
	"settings.json",
	"rules",
	"skills",
	"agents",
	"commands",
	"hooks",
	"output-styles",
	"keybindings.json",
	"themes",
	"workflows",
];

/** `ccp new <name>`: makes the profile dir and links the shared config into it. */
export async function newProfile(
	args: string[],
	ctx: Context,
): Promise<number> {
	const [name] = args;
	if (name === undefined) throw new UsageError("usage: ccp new <profile>");
	checkProfileName(name);
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	if (!isListed(config, name)) {
		throw new CcpError(
			`no profile '${name}' in config.toml; add [profiles.${name}] with its org and label first`,
		);
	}
	const dir = profileDir(home, name);
	await mkdir(dir, { recursive: true });
	const shared = join(home, ".claude");
	const conflicts: string[] = [];
	for (const item of [...standardShared, ...(config.shared ?? [])]) {
		const target = join(shared, item);
		const link = join(dir, item);
		if (!(await exists(target))) continue;
		if (!(await exists(link))) {
			await mkdir(dirname(link), { recursive: true });
			await symlink(target, link);
		} else if ((await linkTarget(link)) !== target) {
			conflicts.push(item);
		}
	}
	if (conflicts.length > 0) {
		throw new CcpError(
			`these paths in ${dir} aren't links into ${shared}; move them aside and run ccp new again:\n${conflicts.map((item) => `  ${item}`).join("\n")}`,
		);
	}
	ctx.stdout.write(`${dir}\n`);
	ctx.stderr.write(`Next: run 'ccp ${name}' and log in with /login.\n`);
	return 0;
}

/** ccp's subcommands, which `ccp <profile>` can't reach as profile names. */
export const subcommands = [
	"new",
	"bind",
	"profile",
	"migrate",
	"move-records",
	"install-shim",
];

/** Throws a usage error unless `name` can name a profile and its directory. */
function checkProfileName(name: string): void {
	if (/^[a-z0-9][a-z0-9-]*$/.test(name) && !subcommands.includes(name)) return;
	throw new UsageError(
		`can't use '${name}' as a profile name; use lowercase letters, digits and dashes, and not a ccp command (${subcommands.join(", ")})`,
	);
}

/** Where the symlink at `path` points, or undefined when it isn't a symlink. */
async function linkTarget(path: string): Promise<string | undefined> {
	return (await lstat(path)).isSymbolicLink() ? readlink(path) : undefined;
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch {
		return false;
	}
}
