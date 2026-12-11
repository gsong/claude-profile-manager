import { constants } from "node:fs";
import {
	access,
	lstat,
	mkdir,
	readlink,
	realpath,
	rename,
	symlink,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";
import { homeOf } from "./launch.ts";

/**
 * `ccp install-shim`: makes `claude` in the shim dir a symlink to ccp. When
 * that shim isn't the first `claude` on PATH, it prints the line that fixes it.
 */
export async function installShim(
	args: string[],
	ctx: Context,
): Promise<number> {
	const home = homeOf(ctx);
	const dir = shimDir(args, ctx, home);
	const shim = join(dir, "claude");
	await mkdir(dir, { recursive: true });
	const existing = await lstat(shim).catch(() => undefined);
	if (existing?.isSymbolicLink()) {
		// Replace only an earlier shim, never Claude's own claude link.
		const target = await readlink(shim);
		if (basename(target) !== "ccp") {
			throw new CcpError(
				`${shim} links to ${target}, not ccp; move it aside first`,
			);
		}
	} else if (existing !== undefined) {
		throw new CcpError(
			`${shim} exists and isn't a symlink; move it aside first`,
		);
	}
	// A new link renamed over the old one, so claude never goes missing.
	const partial = `${shim}.${crypto.randomUUID()}`;
	await symlink(await stableTarget(ctx.self), partial);
	await rename(partial, shim);
	ctx.stdout.write(`${shim}\n`);
	const first = await firstOnPath("claude", ctx);
	if (first === undefined || (await samePath(first, shim)) === false) {
		const spelled = dir.startsWith(`${home}/`)
			? `$HOME${dir.slice(home.length)}`
			: dir;
		ctx.stderr.write(
			`The first claude on PATH is ${first ?? "missing"}, not the shim. Add this to your shell rc, after anything else that changes PATH:\n  export PATH="${spelled}:$PATH"\n`,
		);
	}
	return 0;
}

/** The dir from `--dir <path>`, or the default under ~/.local/share. */
function shimDir(args: string[], ctx: Context, home: string): string {
	if (args.length === 0) return join(home, ".local/share/ccp/bin");
	const [flag, value, ...extra] = args;
	if (flag !== "--dir" || value === undefined || extra.length > 0) {
		throw new UsageError("usage: ccp install-shim [--dir <dir>]");
	}
	return resolve(ctx.cwd, value);
}

/**
 * The path the shim should link to. mise installs a tool at
 * `installs/<tool>/<version>/` and keeps `installs/<tool>/latest` pointing at
 * the newest one. Linking through `latest` keeps the shim working after an
 * upgrade prunes the old version.
 */
async function stableTarget(self: string): Promise<string> {
	const versionDir = dirname(self);
	const toolDir = dirname(versionDir);
	const latest = join(toolDir, "latest");
	if (basename(dirname(toolDir)) !== "installs") return self;
	const sameVersion = await Promise.all([
		realpath(latest),
		realpath(versionDir),
	])
		.then(([a, b]) => a === b)
		.catch(() => false);
	return sameVersion ? join(latest, basename(self)) : self;
}

/** Whether two paths reach the same file. A dangling link only matches itself. */
async function samePath(a: string, b: string): Promise<boolean> {
	const real = (path: string) => realpath(path).catch(() => path);
	return (await real(a)) === (await real(b));
}

async function firstOnPath(
	name: string,
	ctx: Context,
): Promise<string | undefined> {
	for (const dir of (ctx.env.PATH ?? "").split(":").filter(Boolean)) {
		const path = join(dir, name);
		try {
			await access(path, constants.X_OK);
			return path;
		} catch {}
	}
	return undefined;
}
