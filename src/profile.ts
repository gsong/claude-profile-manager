import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig } from "./config.ts";
import type { Context } from "./context.ts";
import { CcpError } from "./errors.ts";
import { homeOf, spelledUnderHome } from "./launch.ts";
import { resolveProfile } from "./resolve.ts";

/**
 * `ccp profile [dir]`: prints the profile a `claude` start in `dir`, by
 * default the current directory, runs under on this Mac. It ignores a set
 * CLAUDE_CONFIG_DIR, so the answer depends only on the dir and the config.
 */
export async function printProfile(
	args: string[],
	ctx: Context,
): Promise<number> {
	const [dir = "."] = args;
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	const cwd = await spelledUnderHome(
		await realDir(resolve(ctx.cwd, dir)),
		home,
	);
	const resolution = resolveProfile({ config, env: {}, cwd, home });
	if (resolution.kind === "passthrough") {
		throw new CcpError(`no profile for ${cwd}`);
	}
	ctx.stdout.write(`${resolution.name}\n`);
	return 0;
}

/** `path` with symlinks resolved, as the shim sees its cwd. Throws unless it's a directory. */
async function realDir(path: string): Promise<string> {
	const isDir = await stat(path).then(
		(stats) => stats.isDirectory(),
		() => false,
	);
	if (!isDir) throw new CcpError(`no such directory: ${path}`);
	return realpath(path);
}
