import { cp, mkdir, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfig, type ProfileConfig } from "./config.ts";
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";
import { homeOf } from "./launch.ts";
import {
	counted,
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
} from "./records.ts";
import { checkDefaultListed, profileDir, profileForDir } from "./resolve.ts";

/**
 * `ccp migrate [--from <dir>] [--apply]`: copies a config dir's history into
 * the profiles, split by binding. Without --apply it only prints the plan.
 */
export async function migrate(args: string[], ctx: Context): Promise<number> {
	const options = parseArgs(args);
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	const source = sourceOf(options.from, ctx.cwd, home);
	const plan = await planCopies(source, config, home);
	if (planProfiles(plan).has(config.default)) checkDefaultListed(config);
	printPlan(plan, config, ctx);
	if (!options.apply) {
		ctx.stderr.write(
			"Dry run: nothing copied. Run 'ccp migrate --apply' to copy.\n",
		);
		return 0;
	}
	await checkProfileDirs(plan, home);
	await applyPlan(plan, source, home);
	return 0;
}

const usage = "usage: ccp migrate [--from <dir>] [--apply]";

function parseArgs(args: string[]): { apply: boolean; from?: string } {
	let apply = false;
	let from: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--apply") apply = true;
		else if (arg === "--from" && args[i + 1] !== undefined) from = args[++i];
		else throw new UsageError(usage);
	}
	return { apply, from };
}

/**
 * The source for `--from`, or ~/.claude by default. Claude keeps .claude.json
 * inside the config dir when CLAUDE_CONFIG_DIR is set, and in home otherwise.
 */
function sourceOf(from: string | undefined, cwd: string, home: string): Source {
	if (from === undefined) {
		return { dir: join(home, ".claude"), state: join(home, ".claude.json") };
	}
	const dir = resolve(cwd, from);
	return { dir, state: join(dir, ".claude.json") };
}

/** Writes one line per item to stdout, and the items left behind to stderr. */
function printPlan(plan: Plan, config: ProfileConfig, ctx: Context): void {
	const width = Math.max(...Object.keys(config.profiles).map((n) => n.length));
	const line = (profile: string, text: string) =>
		ctx.stdout.write(`${profile.padEnd(width)}  ${text}\n`);
	for (const copy of plan.copies) line(copy.profile, copy.item);
	for (const [profile, lines] of plan.history) {
		line(profile, `history.jsonl (${counted(lines.length, "line")})`);
	}
	for (const [profile, state] of plan.state) {
		const count = Object.keys(state.projects).length;
		line(profile, `.claude.json (${counted(count, "project")})`);
	}
	if (plan.leftBehind.length > 0) {
		ctx.stderr.write(
			`Left behind, no transcript names their session: ${plan.leftBehind.join(", ")}\n`,
		);
	}
}

/** Throws unless every profile the plan sends data to has its dir. */
async function checkProfileDirs(plan: Plan, home: string): Promise<void> {
	for (const profile of [...planProfiles(plan)].sort()) {
		if (!(await isDir(profileDir(home, profile)))) {
			throw new CcpError(
				`no profile dir for ${profile}; run 'ccp new ${profile}' first`,
			);
		}
	}
}

/** Every profile the plan copies anything into. */
function planProfiles(plan: Plan): Set<string> {
	return new Set([
		...plan.copies.map((copy) => copy.profile),
		...plan.history.keys(),
		...plan.state.keys(),
	]);
}

async function applyPlan(plan: Plan, source: Source, home: string) {
	for (const copy of plan.copies) {
		await copyNewer(
			join(source.dir, copy.item),
			join(profileDir(home, copy.profile), copy.item),
		);
	}
	for (const [profile, lines] of plan.history) {
		await mergeHistory(join(profileDir(home, profile), "history.jsonl"), lines);
	}
	for (const [profile, state] of plan.state) {
		await mergeState(join(profileDir(home, profile), ".claude.json"), state);
	}
}

/** One item, a path relative to the source dir, bound for one profile. */
interface Copy {
	profile: string;
	item: string;
}

interface Plan {
	copies: Copy[];
	/** Each profile's lines from the source history.jsonl, by profile name in order. */
	history: Map<string, string[]>;
	/** Each profile's path-keyed entries from the source .claude.json, by profile name in order. */
	state: Map<string, ProjectState>;
	/** Items that belong to no profile, relative to the source dir. */
	leftBehind: string[];
}

/** Where migrate reads from: a config dir and the .claude.json that goes with it. */
interface Source {
	dir: string;
	state: string;
}

/** Works out which profile each item in the source goes to. */
async function planCopies(
	from: Source,
	config: ProfileConfig,
	home: string,
): Promise<Plan> {
	const source = from.dir;
	const copies: Copy[] = [];
	const leftBehind: string[] = [];
	const sessionProfiles = new Map<string, string>();
	for (const name of await list(join(source, "projects"))) {
		const transcripts = await readTranscripts(join(source, "projects", name));
		const profile =
			transcripts.cwd === undefined
				? profileForProjectName(config, name, home)
				: profileForDir(config, transcripts.cwd, home);
		copies.push({ profile, item: `projects/${name}` });
		for (const id of transcripts.sessions) sessionProfiles.set(id, profile);
	}
	for (const id of await list(join(source, "file-history"))) {
		const item = `file-history/${id}`;
		const profile = sessionProfiles.get(id);
		if (profile === undefined) leftBehind.push(item);
		else copies.push({ profile, item });
	}
	const history = await splitHistory(
		join(source, "history.jsonl"),
		config,
		home,
	);
	const state = await splitState(from.state, config, home);
	return { copies, history, state, leftBehind };
}

/** The `projects` and `githubRepoPaths` of a .claude.json, grouped by the profile for each path. */
async function splitState(
	path: string,
	config: ProfileConfig,
	home: string,
): Promise<Map<string, ProjectState>> {
	const raw = await readJson(path);
	const groups = new Map<string, ProjectState>();
	const group = (dir: string) => {
		const profile = profileForDir(config, dir, home);
		let state = groups.get(profile);
		if (state === undefined) {
			state = { projects: {}, githubRepoPaths: {} };
			groups.set(profile, state);
		}
		return state;
	};
	const projects = (raw?.projects ?? {}) as Record<string, unknown>;
	for (const [dir, settings] of Object.entries(projects)) {
		group(dir).projects[dir] = settings;
	}
	const repos = (raw?.githubRepoPaths ?? {}) as Record<string, string[]>;
	for (const [repo, dirs] of Object.entries(repos)) {
		for (const dir of dirs) {
			const paths = group(dir).githubRepoPaths;
			paths[repo] = [...(paths[repo] ?? []), dir];
		}
	}
	return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

/** The lines of a history.jsonl, grouped by the profile for their `project`. */
async function splitHistory(
	path: string,
	config: ProfileConfig,
	home: string,
): Promise<Map<string, string[]>> {
	const groups = new Map<string, string[]>();
	for (const line of await readLines(path)) {
		const project = parseLine(line)?.project;
		if (typeof project !== "string") continue;
		const profile = profileForDir(config, project, home);
		groups.set(profile, [...(groups.get(profile) ?? []), line]);
	}
	return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * The profile for a project dir whose transcripts record no cwd. Claude names
 * the dir after its path, with each `/` and `.` turned into `-`, so this
 * matches the longest binding whose path encodes to the name or a prefix of
 * it. A sibling like `a-b` also matches a binding for `a`; the dry run shows it.
 */
function profileForProjectName(
	config: ProfileConfig,
	name: string,
	home: string,
): string {
	let best: { profile: string; length: number } | undefined;
	for (const [dir, profile] of Object.entries(config.bindings)) {
		const encoded = projectDirName(resolve(home, dir));
		const covers = name === encoded || name.startsWith(`${encoded}-`);
		if (covers && encoded.length > (best?.length ?? -1)) {
			best = { profile, length: encoded.length };
		}
	}
	return best?.profile ?? config.default;
}

/** Copies each file under `from` to `to`, unless `to` already has a copy at least as new. */
async function copyNewer(from: string, to: string): Promise<void> {
	await mkdir(to, { recursive: true });
	for (const entry of await readdir(from, { withFileTypes: true })) {
		const source = join(from, entry.name);
		const target = join(to, entry.name);
		if (entry.isDirectory()) {
			await copyNewer(source, target);
		} else if (!(await isAsNew(target, source))) {
			await cp(source, target, { preserveTimestamps: true });
		}
	}
}

/** Whether `path` exists and is modified no earlier than `than`. */
async function isAsNew(path: string, than: string): Promise<boolean> {
	try {
		return (await stat(path)).mtimeMs >= (await stat(than)).mtimeMs;
	} catch {
		return false;
	}
}
