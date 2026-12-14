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
	await addConfigEntry(home, "bindings", key, profile, config.bindings);
	const change =
		before === undefined ? profile : `was ${before}, now ${profile}`;
	ctx.stdout.write(`~/${key}: ${change}\n`);
	return 0;
}

/**
 * Adds `key = value` to the `[table]` table of config.toml, or replaces the
 * entry `key` already has. It edits the file as text, so comments and layout
 * stay. `entries` is the table as loadConfig parsed it.
 */
export async function addConfigEntry(
	home: string,
	table: string,
	key: string,
	value: string | Record<string, string>,
	entries: Record<string, unknown>,
): Promise<void> {
	const path = join(profileConfigDir(home), "config.toml");
	const line = `${JSON.stringify(key)} = ${tomlValue(value)}`;
	const edited = withEntry(await Bun.file(path).text(), table, key, line);
	if (!holds(edited, table, { ...entries, [key]: value })) {
		throw new CcpError(
			`couldn't add the ${table.replace(/s$/, "")} to config.toml safely; add ${line} under [${table}] by hand`,
		);
	}
	// A new file renamed over the old one, so a failed write can't truncate it.
	const partial = `${path}.${crypto.randomUUID()}`;
	await writeFile(partial, edited);
	await rename(partial, path);
}

/** `value` as TOML: a string, or an inline table of strings. */
function tomlValue(value: string | Record<string, string>): string {
	if (typeof value === "string") return JSON.stringify(value);
	const pairs = Object.entries(value).map(
		([key, each]) => `${key} = ${JSON.stringify(each)}`,
	);
	return `{ ${pairs.join(", ")} }`;
}

/**
 * `text` with `line`, the entry for `key`, added after the last line of the
 * `[table]` table, or in a new table at the end when there is none.
 */
function withEntry(
	text: string,
	table: string,
	key: string,
	line: string,
): string {
	const lines = text.split("\n");
	const header = lines.findIndex(
		(each) => each.replace(/#.*$/, "").trim() === `[${table}]`,
	);
	if (header === -1) {
		const ending = text.endsWith("\n") ? "" : "\n";
		return `${text}${ending}\n[${table}]\n${line}\n`;
	}
	let last = header;
	for (let index = header + 1; index < lines.length; index++) {
		const each = lines[index] as string;
		if (/^\s*\[/.test(each)) break;
		if (holdsKey(each, key)) {
			lines[index] = line;
			return lines.join("\n");
		}
		if (each.trim() !== "") last = index;
	}
	lines.splice(last + 1, 0, line);
	return lines.join("\n");
}

/** Whether one line of a table is the entry for `key`. */
function holdsKey(line: string, key: string): boolean {
	try {
		return Object.hasOwn(Bun.TOML.parse(line), key);
	} catch {
		return false;
	}
}

/**
 * Whether `edited` parses with `[table]` equal to `expected`, so a text edit
 * that went wrong never reaches the file.
 */
function holds(
	edited: string,
	table: string,
	expected: Record<string, unknown>,
): boolean {
	try {
		const parsed = Bun.TOML.parse(edited) as Record<string, unknown>;
		return Bun.deepEquals(parsed[table], expected);
	} catch {
		return false;
	}
}
