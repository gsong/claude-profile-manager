import { realpath, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isListed, loadConfig, profileConfigDir } from "./config.ts";
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";
import { homeOf, spelledUnderHome } from "./launch.ts";

/**
 * `ccp bind <profile> [dir]`: binds `dir`, by default the current directory,
 * to the profile. It edits config.toml as text, so comments and layout stay.
 */
export async function bind(args: string[], ctx: Context): Promise<number> {
	const [profile, dir = "."] = args;
	if (profile === undefined) {
		throw new UsageError("usage: ccp bind <profile> [dir]");
	}
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	if (!isListed(config, profile)) {
		throw new CcpError(`no profile '${profile}' in config.toml`);
	}
	// The shim matches against process.cwd(), which resolves symlinks, so the
	// binding must name the resolved directory too.
	const typed = resolve(ctx.cwd, dir);
	const real = await realpath(typed).catch(() => {
		throw new CcpError(`can't bind ${typed}: no such directory`);
	});
	const target = await spelledUnderHome(real, home);
	const key = relative(home, target);
	if (key === "" || key.startsWith("..") || isAbsolute(key)) {
		throw new CcpError(
			`can't bind ${target}: a binding must be a directory below ~`,
		);
	}
	const before = config.bindings[key];
	if (before === profile) {
		ctx.stdout.write(`~/${key}: ${profile}, unchanged\n`);
		return 0;
	}
	const path = join(profileConfigDir(home), "config.toml");
	const edited = withBinding(await Bun.file(path).text(), key, profile);
	if (!bindsTo(edited, key, profile, config.bindings)) {
		throw new CcpError(
			`couldn't add the binding to config.toml safely; add ${JSON.stringify(key)} = ${JSON.stringify(profile)} under [bindings] by hand`,
		);
	}
	// A new file renamed over the old one, so a failed write can't truncate it.
	const partial = `${path}.${crypto.randomUUID()}`;
	await writeFile(partial, edited);
	await rename(partial, path);
	const change =
		before === undefined ? profile : `was ${before}, now ${profile}`;
	ctx.stdout.write(`~/${key}: ${change}\n`);
	return 0;
}

/**
 * `text` with a binding line for `key` added after the last line of the
 * [bindings] table, or in a new table at the end when there is none.
 */
function withBinding(text: string, key: string, profile: string): string {
	const line = `${JSON.stringify(key)} = ${JSON.stringify(profile)}`;
	const lines = text.split("\n");
	const header = lines.findIndex((each) =>
		/^\s*\[bindings\]\s*(#.*)?$/.test(each),
	);
	if (header === -1) {
		const ending = text.endsWith("\n") ? "" : "\n";
		return `${text}${ending}\n[bindings]\n${line}\n`;
	}
	let last = header;
	for (let index = header + 1; index < lines.length; index++) {
		const each = lines[index] as string;
		if (/^\s*\[/.test(each)) break;
		if (bindsKey(each, key)) {
			lines[index] = line;
			return lines.join("\n");
		}
		if (each.trim() !== "") last = index;
	}
	lines.splice(last + 1, 0, line);
	return lines.join("\n");
}

/** Whether one line of the [bindings] table is the binding for `key`. */
function bindsKey(line: string, key: string): boolean {
	try {
		return Object.hasOwn(Bun.TOML.parse(line), key);
	} catch {
		return false;
	}
}

/**
 * Whether `edited` parses with `key` bound to `profile` and every other
 * binding as it was, so a text edit that went wrong never reaches the file.
 */
function bindsTo(
	edited: string,
	key: string,
	profile: string,
	bindings: Record<string, string>,
): boolean {
	try {
		const parsed = Bun.TOML.parse(edited) as { bindings?: unknown };
		const expected = { ...bindings, [key]: profile };
		return Bun.deepEquals(parsed.bindings, expected);
	} catch {
		return false;
	}
}
