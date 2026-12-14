import { mkdir, readdir, readFile, rename, rmdir } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isListed, loadConfig, type ProfileConfig } from "./config.ts";
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";
import { homeOf } from "./launch.ts";
import {
	counted,
	isAtOrBelow,
	isDir,
	list,
	mergeHistory,
	mergeState,
	type ProjectState,
	parseLine,
	projectDirName,
	readJson,
	readLines,
	readTranscripts,
	writePrivate,
} from "./records.ts";
import { profileDir, profileForDir, resolveProfile } from "./resolve.ts";
import { sessionIn } from "./sessions.ts";

/**
 * `ccp move-records <dir> --to <profile> [--path <new dir>] [--apply [--include-name-matches]]`: moves
 * the records of `dir`, and of every directory below it, from the other
 * profiles into one profile. Without --apply it only prints the plan.
 */
export async function moveRecords(
	args: string[],
	ctx: Context,
): Promise<number> {
	const options = parseArgs(args);
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	if (!isListed(config, options.to)) {
		throw new CcpError(`no profile '${options.to}' in config.toml`);
	}
	const dir = resolve(ctx.cwd, options.dir);
	const paths = { from: dir, to: resolve(ctx.cwd, options.path ?? dir) };
	const nested =
		isAtOrBelow(paths.to, paths.from) || isAtOrBelow(paths.from, paths.to);
	if (paths.from !== paths.to && nested) {
		throw new CcpError(
			`can't move records between ${paths.from} and ${paths.to}, since one holds the other`,
		);
	}
	const plan = await planMove(config, home, paths, options.to);
	printPlan(plan, ctx);
	const byName = plan.sources.flatMap((source) =>
		source.items.filter((each) => each.byName),
	).length;
	if (byName > 0) {
		ctx.stderr.write(
			"(matched by name): the dir has no transcript, so only its name ties it to the directory. The name can't tell '/' from '-' or '.', so check it belongs, then add --include-name-matches to --apply.\n",
		);
	}
	if (options.apply) {
		if (byName > 0 && !options.includeNameMatches) {
			throw new CcpError(
				`${counted(byName, "project dir")} matched by name; check the plan, then run again with --apply --include-name-matches; nothing moved`,
			);
		}
		await checkCanApply(plan, home, ctx);
		await applyPlan(plan, home);
	}
	const bound = profileForDir(config, paths.to, home);
	if (bound !== options.to) {
		ctx.stderr.write(
			`New sessions in ${paths.to} ${newSessionFate(config, paths.to, home)}. Run 'ccp bind ${options.to} ${paths.to}' to send them to ${options.to}.\n`,
		);
	}
	if (!options.apply) {
		ctx.stderr.write(
			"Dry run: nothing moved. Run again with --apply to move.\n",
		);
	}
	return 0;
}

const usage =
	"usage: ccp move-records <dir> --to <profile> [--path <new dir>] [--apply [--include-name-matches]]";

interface Options {
	dir: string;
	to: string;
	path?: string;
	apply: boolean;
	/** Lets --apply move the project dirs that only their name ties to the directory. */
	includeNameMatches: boolean;
}

function parseArgs(args: string[]): Options {
	let dir: string | undefined;
	let to: string | undefined;
	let path: string | undefined;
	let apply = false;
	let includeNameMatches = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--apply") apply = true;
		else if (arg === "--include-name-matches") includeNameMatches = true;
		else if (arg === "--to" && args[i + 1] !== undefined) to = args[++i];
		else if (arg === "--path" && args[i + 1] !== undefined) path = args[++i];
		else if (!arg.startsWith("-") && dir === undefined) dir = arg;
		else throw new UsageError(usage);
	}
	if (dir === undefined || to === undefined) throw new UsageError(usage);
	return { dir, to, path, apply, includeNameMatches };
}

/** The directory whose records move, and the path they take in the target. */
interface Paths {
	from: string;
	to: string;
}

/** A dir, relative to a profile dir, and the name it takes in the target. */
interface Item {
	item: string;
	as: string;
	/** Set when only the dir's name, which is lossy, ties it to the directory. */
	byName?: boolean;
}

/**
 * Throws unless the target profile has its dir, no claude runs in either
 * path, and no file the plan moves already exists in the target.
 */
async function checkCanApply(
	plan: Plan,
	home: string,
	ctx: Context,
): Promise<void> {
	const { paths, to } = plan;
	if (!(await isDir(profileDir(home, to)))) {
		throw new CcpError(`no profile dir for ${to}; run 'ccp new ${to}' first`);
	}
	const session = await sessionIn([paths.from, paths.to], home, ctx);
	if (session !== undefined) {
		throw new CcpError(
			`a claude session (pid ${session.pid}) runs in ${session.cwd}; quit it, then run this again`,
		);
	}
	const target = profileDir(home, to);
	for (const source of plan.sources) {
		const from = profileDir(home, source.from);
		for (const { item, as } of source.items) {
			if (join(from, item) === join(target, as)) continue;
			for (const file of await filesIn(join(from, item))) {
				if (await Bun.file(join(target, as, file)).exists()) {
					throw new CcpError(`${to} already has ${as}/${file}; nothing moved`);
				}
			}
		}
	}
}

/** What moves out of one profile into the target. */
interface SourcePlan {
	from: string;
	/** Dirs such as `projects/<name>` and `file-history/<session id>`. */
	items: Item[];
	/** The history.jsonl lines that move, as the source has them. */
	history: string[];
	/** The .claude.json entries that move, as the source has them. */
	state: ProjectState;
}

interface Plan {
	to: string;
	paths: Paths;
	sources: SourcePlan[];
}

async function planMove(
	config: ProfileConfig,
	home: string,
	paths: Paths,
	to: string,
): Promise<Plan> {
	const sources: SourcePlan[] = [];
	for (const from of Object.keys(config.profiles).sort()) {
		// The target's own records need a move only to take the new path.
		if (from === to && paths.from === paths.to) continue;
		const source = await planSource(profileDir(home, from), paths);
		const moves = source.items.length + source.history.length;
		if (moves > 0 || hasEntries(source.state)) {
			sources.push({ from, ...source });
		}
	}
	return { to, paths, sources };
}

async function planSource(
	source: string,
	paths: Paths,
): Promise<Omit<SourcePlan, "from">> {
	const dir = paths.from;
	const items: Item[] = [];
	const sessions: string[] = [];
	const folders: { name: string; cwd?: string; sessions: string[] }[] = [];
	for (const name of await list(join(source, "projects"))) {
		const transcripts = await readTranscripts(join(source, "projects", name));
		folders.push({ name, ...transcripts });
	}
	const historyLines = await readLines(join(source, "history.jsonl"));
	const rawState = await readJson(join(source, ".claude.json"));
	const known = knownPaths(folders, historyLines, rawState);
	for (const { name, cwd, ...transcripts } of folders) {
		// A dir matches when its name is the directory's, since /resume finds
		// sessions by that name, even if its transcripts record an older path
		// or none. Below the directory its transcripts' cwd decides. A dir with
		// no transcript, such as one holding only memory, has only its name,
		// which is lossy: a path the profile records or the disk holds settles
		// it, and the plan flags a dir nothing settles.
		let matches = name === projectDirName(dir);
		let byName = false;
		if (!matches && cwd !== undefined) matches = isAtOrBelow(cwd, dir);
		else if (!matches) {
			const owner = await ownerOfName(name, dir, known);
			matches = owner !== "elsewhere";
			byName = owner === "unknown";
		}
		if (!matches) continue;
		items.push({
			item: `projects/${name}`,
			as: `projects/${renamedFolder(name, paths)}`,
			...(byName && { byName }),
		});
		sessions.push(...transcripts.sessions);
	}
	for (const id of sessions.sort()) {
		if (await isDir(join(source, "file-history", id))) {
			const item = `file-history/${id}`;
			items.push({ item, as: item });
		}
	}
	const history = historyLines.filter((line) => {
		const project = parseLine(line)?.project;
		return typeof project === "string" && isAtOrBelow(project, dir);
	});
	const state = stateAtOrBelow(rawState, dir);
	return { items, history, state };
}

/**
 * The paths a profile records: its transcripts' cwds, its history.jsonl
 * projects, and the paths in its .claude.json.
 */
function knownPaths(
	folders: { cwd?: string }[],
	history: string[],
	state: Record<string, unknown> | undefined,
): string[] {
	const paths = new Set<string>();
	for (const { cwd } of folders) if (cwd !== undefined) paths.add(cwd);
	for (const line of history) {
		const project = parseLine(line)?.project;
		if (typeof project === "string") paths.add(project);
	}
	for (const path of Object.keys((state?.projects ?? {}) as object)) {
		paths.add(path);
	}
	const repos = (state?.githubRepoPaths ?? {}) as Record<string, string[]>;
	for (const each of Object.values(repos))
		for (const path of each) paths.add(path);
	return [...paths];
}

/**
 * Who a project dir `name` with no transcript belongs to: a path at or below
 * `dir` ("below"), another path, such as the sibling `src/app-c` of
 * `src/app` ("elsewhere"), or nothing known ("unknown"). A path the profile
 * records under that exact name decides first. Otherwise a sibling whose own
 * name `name` starts with, among the recorded paths or on disk, claims it.
 */
async function ownerOfName(
	name: string,
	dir: string,
	known: string[],
): Promise<"below" | "elsewhere" | "unknown"> {
	const prefix = `${projectDirName(dir)}-`;
	if (!name.startsWith(prefix)) return "elsewhere";
	const exact = known.find((path) => projectDirName(path) === name);
	if (exact !== undefined) {
		return isAtOrBelow(exact, dir) ? "below" : "elsewhere";
	}
	const siblings = known.filter((path) => !isAtOrBelow(path, dir));
	const parent = dirname(dir);
	for (const entry of await list(parent)) {
		const sibling = join(parent, entry);
		if (sibling !== dir && entry.startsWith(basename(dir))) {
			siblings.push(sibling);
		}
	}
	const owned = siblings.some((path) => {
		const own = projectDirName(path);
		return (
			own.length >= prefix.length &&
			(name === own || name.startsWith(`${own}-`))
		);
	});
	return owned ? "elsewhere" : "unknown";
}

/** The `projects` entries and `githubRepoPaths` paths of a .claude.json at or below `dir`. */
function stateAtOrBelow(
	raw: Record<string, unknown> | undefined,
	dir: string,
): ProjectState {
	const state: ProjectState = { projects: {}, githubRepoPaths: {} };
	const projects = (raw?.projects ?? {}) as Record<string, unknown>;
	for (const [path, settings] of Object.entries(projects)) {
		if (isAtOrBelow(path, dir)) state.projects[path] = settings;
	}
	const repos = (raw?.githubRepoPaths ?? {}) as Record<string, string[]>;
	for (const [repo, paths] of Object.entries(repos)) {
		const moving = paths.filter((path) => isAtOrBelow(path, dir));
		if (moving.length > 0) state.githubRepoPaths[repo] = moving;
	}
	return state;
}

function printPlan(plan: Plan, ctx: Context): void {
	for (const source of plan.sources) {
		const line = (text: string) =>
			ctx.stdout.write(`${source.from} -> ${plan.to}  ${text}\n`);
		for (const { item, as, byName } of source.items) {
			const moved = item === as ? item : `${item} as ${as}`;
			line(byName ? `${moved} (matched by name)` : moved);
		}
		if (source.history.length > 0) {
			line(`history.jsonl (${counted(source.history.length, "line")})`);
		}
		const states = Object.keys(source.state.projects).length;
		if (states > 0) line(`.claude.json (${counted(states, "project")})`);
	}
}

async function applyPlan(plan: Plan, home: string): Promise<void> {
	const { paths } = plan;
	const target = profileDir(home, plan.to);
	for (const source of plan.sources) {
		const from = profileDir(home, source.from);
		for (const { item, as } of source.items) {
			await moveTree(join(from, item), join(target, as));
			if (item.startsWith("projects/") && paths.from !== paths.to) {
				await renameCwds(join(target, as), paths);
			}
		}
		// Each write goes into the target first, so a failure between the
		// writes leaves the records in both profiles, never in neither.
		if (source.history.length > 0) {
			const lines = source.history.map((line) => renamedLine(line, paths));
			await mergeHistory(join(target, "history.jsonl"), lines);
			await dropLines(join(from, "history.jsonl"), source.history);
		}
		if (hasEntries(source.state)) {
			const state = renamedState(source.state, paths);
			await mergeState(join(target, ".claude.json"), state, {
				overwrite: true,
			});
			await dropState(join(from, ".claude.json"), source.state);
		}
	}
}

/** Removes the entries and repo paths in `state` from the .claude.json at `path`. */
async function dropState(path: string, state: ProjectState): Promise<void> {
	const current = await readJson(path);
	if (current === undefined) return;
	const projects = { ...(current.projects as Record<string, unknown>) };
	for (const dir of Object.keys(state.projects)) delete projects[dir];
	const repos: Record<string, string[]> = {};
	const currentRepos = (current.githubRepoPaths ?? {}) as Record<
		string,
		string[]
	>;
	for (const [repo, paths] of Object.entries(currentRepos)) {
		const moved = state.githubRepoPaths[repo] ?? [];
		const kept = paths.filter((path) => !moved.includes(path));
		if (kept.length > 0) repos[repo] = kept;
	}
	const dropped = { ...current, projects, githubRepoPaths: repos };
	await writePrivate(path, `${JSON.stringify(dropped, null, 2)}\n`);
}

/** Removes each of `lines` from the file at `path`. */
async function dropLines(path: string, lines: string[]): Promise<void> {
	const dropped = new Set(lines);
	const kept = (await readLines(path)).filter((line) => !dropped.has(line));
	await writePrivate(path, kept.map((line) => `${line}\n`).join(""));
}

/**
 * Moves the dir `from` to `to` with renames. When `to` exists, it moves each
 * entry into it and removes `from` once empty.
 */
async function moveTree(from: string, to: string): Promise<void> {
	if (from === to) return;
	if (!(await isDir(to))) {
		await mkdir(dirname(to), { recursive: true });
		await rename(from, to);
		return;
	}
	for (const entry of await readdir(from, { withFileTypes: true })) {
		const source = join(from, entry.name);
		const target = join(to, entry.name);
		if (entry.isDirectory()) await moveTree(source, target);
		else await rename(source, target);
	}
	await rmdir(from);
}

/**
 * Rewrites, in each transcript under `dir`, every `cwd` at or below the old
 * path to the same place under the new one. Other lines keep their bytes.
 */
async function renameCwds(dir: string, paths: Paths): Promise<void> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			await renameCwds(path, paths);
			continue;
		}
		if (!entry.name.endsWith(".jsonl")) continue;
		const text = await readFile(path, "utf8");
		const lines = text.split("\n").map((line) => renamedCwdLine(line, paths));
		const rewritten = lines.join("\n");
		if (rewritten !== text) await writePrivate(path, rewritten);
	}
}

/**
 * A transcript line with every `cwd` key, at any depth, at or below the old
 * path moved under the new one. A line that `JSON.stringify` wouldn't write
 * back byte for byte stays as it is, so no other bytes change.
 */
function renamedCwdLine(line: string, paths: Paths): string {
	const parsed = parseLine(line);
	if (parsed === undefined || JSON.stringify(parsed) !== line) return line;
	return JSON.stringify(withCwdsRenamed(parsed, paths));
}

/** `value` with each `cwd` key at or below the old path under the new one. */
function withCwdsRenamed(value: unknown, paths: Paths): unknown {
	if (Array.isArray(value))
		return value.map((each) => withCwdsRenamed(each, paths));
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, each]) => [
			key,
			key === "cwd" && typeof each === "string" && isAtOrBelow(each, paths.from)
				? renamed(each, paths)
				: withCwdsRenamed(each, paths),
		]),
	);
}

/** A history.jsonl line with its `project` under the new path. */
function renamedLine(line: string, paths: Paths): string {
	if (paths.from === paths.to) return line;
	const parsed = parseLine(line) as Record<string, unknown>;
	return JSON.stringify({
		...parsed,
		project: renamed(parsed.project as string, paths),
	});
}

/** `state` with each path under the new one. */
function renamedState(state: ProjectState, paths: Paths): ProjectState {
	const projects = Object.fromEntries(
		Object.entries(state.projects).map(([dir, settings]) => [
			renamed(dir, paths),
			settings,
		]),
	);
	const githubRepoPaths = Object.fromEntries(
		Object.entries(state.githubRepoPaths).map(([repo, dirs]) => [
			repo,
			dirs.map((dir) => renamed(dir, paths)),
		]),
	);
	return { projects, githubRepoPaths };
}

/**
 * The project dir name `name` takes under the new path. Claude names the dir
 * after its path, with each `/` and `.` turned into `-`.
 */
function renamedFolder(name: string, paths: Paths): string {
	const from = projectDirName(paths.from);
	if (name !== from && !name.startsWith(`${from}-`)) return name;
	return projectDirName(paths.to) + name.slice(from.length);
}

/** `path`, at or below the old path, moved to the same place under the new one. */
function renamed(path: string, paths: Paths): string {
	return paths.to + path.slice(paths.from.length);
}

/** The paths of the files under `dir`, relative to it. */
async function filesIn(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => !entry.isDirectory())
		.map((entry) => relative(dir, join(entry.parentPath, entry.name)));
}

function hasEntries(state: ProjectState): boolean {
	return (
		Object.keys(state.projects).length +
			Object.keys(state.githubRepoPaths).length >
		0
	);
}

/** What a new session in `dir` does: the profile it runs under, or why it would fail. */
function newSessionFate(
	config: ProfileConfig,
	dir: string,
	home: string,
): string {
	try {
		const resolution = resolveProfile({ config, env: {}, cwd: dir, home });
		return `run under ${resolution.kind === "profile" ? resolution.name : "no profile"}`;
	} catch (error) {
		if (!(error instanceof CcpError)) throw error;
		return `would fail: ${error.message}`;
	}
}
