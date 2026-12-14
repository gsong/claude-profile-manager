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

/** Where a path's records now live; a path it leaves alone comes back unchanged. */
export type Rename = (path: string) => string;

/**
 * The project dir name `name` takes when `from` moves to `to`. Claude names
 * the dir after its path, with each `/` and `.` turned into `-`.
 */
export function renamedFolder(
	name: string,
	{ from, to }: { from: string; to: string },
): string {
	const encoded = projectDirName(from);
	if (name !== encoded && !name.startsWith(`${encoded}-`)) return name;
	return projectDirName(to) + name.slice(encoded.length);
}

/**
 * A transcript's text with every `cwd` key, at any depth, renamed. A line
 * that `JSON.stringify` wouldn't write back byte for byte stays as it is, so
 * no other bytes change.
 */
export function renamedTranscript(text: string, rename: Rename): string {
	return text
		.split("\n")
		.map((line) => {
			const parsed = parseLine(line);
			if (parsed === undefined || JSON.stringify(parsed) !== line) return line;
			return JSON.stringify(withCwdsRenamed(parsed, rename));
		})
		.join("\n");
}

/** A history.jsonl line with its `project` renamed. */
export function renamedHistoryLine(line: string, rename: Rename): string {
	const parsed = parseLine(line);
	const project = parsed?.project;
	if (typeof project !== "string" || rename(project) === project) return line;
	return JSON.stringify({ ...parsed, project: rename(project) });
}

/**
 * `state` with each path renamed. When a renamed path already has an entry,
 * that entry wins, as it does when merging.
 */
export function renamedState(
	state: ProjectState,
	rename: Rename,
): ProjectState {
	const projects: Record<string, unknown> = {};
	for (const [dir, settings] of Object.entries(state.projects)) {
		const renamed = rename(dir);
		if (!Object.hasOwn(projects, renamed) || renamed === dir) {
			projects[renamed] = settings;
		}
	}
	const githubRepoPaths = Object.fromEntries(
		Object.entries(state.githubRepoPaths).map(([repo, dirs]) => [
			repo,
			[...new Set(dirs.map(rename))],
		]),
	);
	return { projects, githubRepoPaths };
}

/**
 * The session ids of a project dir's transcripts, the first cwd each one
 * records, and the first cwd any of them records.
 */
export async function readTranscripts(dir: string): Promise<{
	sessions: string[];
	cwd?: string;
	cwds: Map<string, string | undefined>;
}> {
	const sessions: string[] = [];
	const cwds = new Map<string, string | undefined>();
	let cwd: string | undefined;
	for (const file of await list(dir)) {
		if (!file.endsWith(".jsonl")) continue;
		const id = file.slice(0, -".jsonl".length);
		sessions.push(id);
		cwds.set(id, await firstCwd(join(dir, file)));
		cwd ??= cwds.get(id);
	}
	return { sessions, cwd, cwds };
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

/** `value` with each `cwd` key renamed. */
function withCwdsRenamed(value: unknown, rename: Rename): unknown {
	if (Array.isArray(value))
		return value.map((each) => withCwdsRenamed(each, rename));
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, each]) => [
			key,
			key === "cwd" && typeof each === "string"
				? rename(each)
				: withCwdsRenamed(each, rename),
		]),
	);
}
