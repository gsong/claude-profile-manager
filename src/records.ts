import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The path-keyed parts of a .claude.json. */
export interface ProjectState {
	/** Settings Claude keeps per project path, such as allowed tools and trust. */
	projects: Record<string, unknown>;
	/** Each GitHub repo, mapped to the local paths that hold it. */
	githubRepoPaths: Record<string, string[]>;
}

/** Claude's project dir name for a path: each `/` and `.` becomes `-`. */
export function projectDirName(path: string): string {
	return path.replace(/[/.]/g, "-");
}

/** Whether `path` is `dir` or lies below it. */
export function isAtOrBelow(path: string, dir: string): boolean {
	return path === dir || path.startsWith(`${dir}/`);
}

/** The session ids of a project dir's transcripts, and the first cwd they record. */
export async function readTranscripts(
	dir: string,
): Promise<{ sessions: string[]; cwd?: string }> {
	const sessions: string[] = [];
	let cwd: string | undefined;
	for (const file of await list(dir)) {
		if (!file.endsWith(".jsonl")) continue;
		sessions.push(file.slice(0, -".jsonl".length));
		cwd ??= await firstCwd(join(dir, file));
	}
	return { sessions, cwd };
}

/** Adds `lines` to the history file at `path`, drops repeats, and sorts it by timestamp. */
export async function mergeHistory(
	path: string,
	lines: string[],
): Promise<void> {
	const merged = [...new Set([...(await readLines(path)), ...lines])];
	const time = (line: string) => Number(parseLine(line)?.timestamp ?? 0);
	merged.sort((a, b) => time(a) - time(b));
	await writePrivate(path, merged.map((line) => `${line}\n`).join(""));
}

/**
 * Adds `state` to the .claude.json at `path`. Entries the file already has
 * win, unless `overwrite` is set.
 */
export async function mergeState(
	path: string,
	state: ProjectState,
	{ overwrite = false } = {},
): Promise<void> {
	const current = (await readJson(path)) ?? {};
	const repos = { ...(current.githubRepoPaths as Record<string, string[]>) };
	for (const [repo, dirs] of Object.entries(state.githubRepoPaths)) {
		repos[repo] = [...new Set([...(repos[repo] ?? []), ...dirs])];
	}
	const merged = {
		...current,
		projects: overwrite
			? { ...(current.projects as object), ...state.projects }
			: { ...state.projects, ...(current.projects as object) },
		githubRepoPaths: repos,
	};
	await writePrivate(path, `${JSON.stringify(merged, null, 2)}\n`);
}

/**
 * Writes `text` to `path`, readable by its owner only. It writes a new file
 * and renames it over the old one, so a failed write can't truncate it.
 */
export async function writePrivate(path: string, text: string): Promise<void> {
	const partial = `${path}.${crypto.randomUUID()}`;
	await writeFile(partial, text, { mode: 0o600 });
	await rename(partial, path);
}

/** The JSON object in the file at `path`, or undefined when there's no file. */
export async function readJson(
	path: string,
): Promise<Record<string, unknown> | undefined> {
	const file = Bun.file(path);
	if (!(await file.exists())) return undefined;
	return (await file.json()) as Record<string, unknown>;
}

/** The non-empty lines of the file at `path`, or none when it doesn't exist. */
export async function readLines(path: string): Promise<string[]> {
	try {
		return (await readFile(path, "utf8")).split("\n").filter(Boolean);
	} catch {
		return [];
	}
}

/** The sorted entry names in `dir`, or none when it doesn't exist. */
export async function list(dir: string): Promise<string[]> {
	try {
		return (await readdir(dir)).sort();
	} catch {
		return [];
	}
}

export function counted(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export async function isDir(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}

export function parseLine(line: string): Record<string, unknown> | undefined {
	try {
		return JSON.parse(line) as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

/** The first `cwd` field in a transcript's lines. */
async function firstCwd(path: string): Promise<string | undefined> {
	for (const line of (await readFile(path, "utf8")).split("\n")) {
		const cwd = parseLine(line)?.cwd;
		if (typeof cwd === "string") return cwd;
	}
	return undefined;
}
