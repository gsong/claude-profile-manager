import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CcpError } from "./errors.ts";

/**
 * The args for `claude` with the overlay applied. Claude keeps only the last
 * `--settings`, so when the caller passes its own, ccp merges the caller's
 * settings over the overlay into one file and passes only that.
 */
export async function withOverlay(
	overlay: string | undefined,
	args: string[],
	profileDir: string,
): Promise<string[]> {
	if (overlay === undefined) return args;
	const { callerSettings, rest } = splitSettings(args);
	if (callerSettings.length === 0) return ["--settings", overlay, ...rest];
	let merged = await readSettings(overlay, `overlay ${overlay}`);
	for (const value of callerSettings) {
		merged = deepMerge(
			merged,
			await readSettings(value, `--settings ${value}`),
		);
	}
	return ["--settings", await writeMerged(merged, profileDir), ...rest];
}

function splitSettings(args: string[]): {
	callerSettings: string[];
	rest: string[];
} {
	const callerSettings: string[] = [];
	const rest: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index] as string;
		const next = args[index + 1];
		// Everything after -- belongs to claude as plain arguments.
		if (arg === "--") {
			rest.push(...args.slice(index));
			break;
		}
		if (arg === "--settings" && next !== undefined) {
			callerSettings.push(next);
			index++;
		} else if (arg.startsWith("--settings=")) {
			callerSettings.push(arg.slice("--settings=".length));
		} else {
			rest.push(arg);
		}
	}
	return { callerSettings, rest };
}

/**
 * A settings value: inline JSON when it starts with `{`, else a file path.
 * `source` names it in the error when it can't be read.
 */
async function readSettings(value: string, source: string): Promise<unknown> {
	try {
		if (value.trimStart().startsWith("{")) return JSON.parse(value);
		return await Bun.file(value).json();
	} catch (error) {
		throw new CcpError(`can't read ${source}: ${(error as Error).message}`);
	}
}

/** `over` merged into `base` at every depth. `over` wins clashes; arrays are replaced. */
function deepMerge(base: unknown, over: unknown): unknown {
	if (!isPlainObject(base) || !isPlainObject(over)) return over;
	const merged: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(over)) {
		merged[key] = key in base ? deepMerge(base[key], value) : value;
	}
	return merged;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Writes `settings` into the profile's own dir, readable only by its owner, in
 * a file named by its content hash. ccp execs claude and can't delete the file
 * after, so the same settings reuse one file. It writes a random name first
 * and renames it, so claude never reads a half-written file.
 */
async function writeMerged(
	settings: unknown,
	profileDir: string,
): Promise<string> {
	const text = JSON.stringify(settings);
	const hash = new Bun.CryptoHasher("sha256").update(text).digest("hex");
	const dir = join(profileDir, "ccp-settings");
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, `${hash.slice(0, 16)}.json`);
	const partial = `${path}.${crypto.randomUUID()}`;
	await writeFile(partial, text, { mode: 0o600, flag: "wx" });
	await rename(partial, path);
	return path;
}
