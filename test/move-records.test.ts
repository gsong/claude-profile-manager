import { expect, test } from "bun:test";
import {
	mkdir,
	readdir,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHarness, type Harness, twoProfiles } from "./harness.ts";

/** twoProfiles, with `src/app` bound to client-a. */
const appBound = `${twoProfiles}
[bindings]
"src/app" = "client-a"
`;

/** Claude's project dir name for a path: each `/` and `.` becomes `-`. */
function projectDirName(path: string): string {
	return path.replace(/[/.]/g, "-");
}

/** A profile's dir in the harness home. */
function profilePath(harness: Harness, profile: string): string {
	return join(harness.home, ".claude-profiles", profile);
}

/** Makes the dirs `ccp new` would have made for each profile. */
async function makeProfiles(harness: Harness, ...names: string[]) {
	for (const name of names) {
		await mkdir(profilePath(harness, name), { recursive: true });
	}
}

/**
 * Writes a transcript for session `id`, run in `cwd`, into a profile's
 * projects/, and gives its path. Each line records the cwd, as Claude's do.
 */
async function addTranscript(
	harness: Harness,
	profile: string,
	cwd: string,
	id: string,
): Promise<string> {
	const path = join(
		profilePath(harness, profile),
		"projects",
		projectDirName(cwd),
		`${id}.jsonl`,
	);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		[
			JSON.stringify({ type: "user", cwd, sessionId: id }),
			JSON.stringify({ type: "assistant", cwd, sessionId: id }),
			"",
		].join("\n"),
	);
	return path;
}

/** A running process the fake lsof and ps report. */
interface FakeProcess {
	pid: number;
	/** Its working directory, as lsof gives it: resolved through symlinks. */
	cwd: string;
	args: string;
}

/** Fakes lsof and ps so that they report `processes`, as their macOS versions do. */
async function runningProcesses(harness: Harness, processes: FakeProcess[]) {
	const lsof = processes
		.map((each) => `p${each.pid}\nfcwd\nn${each.cwd}\n`)
		.join("");
	const ps = processes.map((each) => `${each.pid} ${each.args}\n`).join("");
	await harness.addProgram("real-bin", "lsof", `printf '%s' '${lsof}'\n`);
	await harness.addProgram("real-bin", "ps", `printf '%s' '${ps}'\n`);
}

/** Fakes lsof and ps so that no claude process runs anywhere. */
async function noSessions(harness: Harness) {
	await harness.addProgram("real-bin", "lsof");
	await harness.addProgram("real-bin", "ps");
}

test("ccp move-records without --apply prints what would move and moves nothing", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(appBound);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const transcript = await addTranscript(harness, "work", app, "s1");

	const result = await harness.run(["move-records", app, "--to", "client-a"]);

	expect(result.exitCode).toBe(0);
	expect(result.stdout).toBe(
		`work -> client-a  projects/${projectDirName(app)}\n`,
	);
	expect(result.stderr).toBe(
		"Dry run: nothing moved. Run again with --apply to move.\n",
	);
	expect(await readFile(transcript, "utf8")).toContain('"s1"');
	expect(await readdir(profilePath(harness, "client-a"))).toEqual([]);
});

test("ccp move-records --apply moves the project dirs of the directory and those below it, and leaves a sibling", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(appBound);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const api = join(app, "api");
	const sibling = join(harness.home, "src/app-b");
	await addTranscript(harness, "work", app, "s1");
	await addTranscript(harness, "work", api, "s2");
	await addTranscript(harness, "work", sibling, "s3");
	const subagent = join(
		profilePath(harness, "work"),
		"projects",
		projectDirName(app),
		"s1/subagents/agent-1.jsonl",
	);
	await mkdir(dirname(subagent), { recursive: true });
	await writeFile(subagent, "{}\n");

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(result.exitCode).toBe(0);
	expect(result.stderr).toBe("");
	expect(
		(await readdir(join(profilePath(harness, "client-a"), "projects"))).sort(),
	).toEqual([projectDirName(app), projectDirName(api)].sort());
	expect(
		(
			await readdir(
				join(profilePath(harness, "client-a"), "projects", projectDirName(app)),
				{ recursive: true },
			)
		).sort(),
	).toEqual(
		["s1", "s1.jsonl", "s1/subagents", "s1/subagents/agent-1.jsonl"].sort(),
	);
	expect(await readdir(join(profilePath(harness, "work"), "projects"))).toEqual(
		[projectDirName(sibling)],
	);
});

test("ccp move-records --apply moves the file-history of each moved session", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	await addTranscript(harness, "work", app, "s1");
	await addTranscript(harness, "work", join(harness.home, "src/other"), "s2");
	for (const id of ["s1", "s2"]) {
		const dir = join(profilePath(harness, "work"), "file-history", id);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "abc@v1"), `${id} before\n`);
	}

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(result.stdout).toBe(
		[
			`work -> client-a  projects/${projectDirName(app)}`,
			"work -> client-a  file-history/s1",
			"",
		].join("\n"),
	);
	expect(
		await readFile(
			join(profilePath(harness, "client-a"), "file-history/s1/abc@v1"),
			"utf8",
		),
	).toBe("s1 before\n");
	expect(
		await readdir(join(profilePath(harness, "work"), "file-history")),
	).toEqual(["s2"]);
});

/** One history.jsonl line, as Claude writes it. */
function historyLine(project: string, timestamp: number): string {
	return JSON.stringify({ display: `at ${timestamp}`, timestamp, project });
}

test("ccp move-records --apply moves the directory's history.jsonl lines and keeps the target in time order", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const api = join(app, "api");
	const other = join(harness.home, "src/other");
	const workHistory = join(profilePath(harness, "work"), "history.jsonl");
	const clientHistory = join(profilePath(harness, "client-a"), "history.jsonl");
	await writeFile(
		workHistory,
		[historyLine(app, 1), historyLine(other, 2), historyLine(api, 4), ""].join(
			"\n",
		),
	);
	await writeFile(clientHistory, `${historyLine(app, 3)}\n`);

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(result.stdout).toBe("work -> client-a  history.jsonl (2 lines)\n");
	expect(await readFile(clientHistory, "utf8")).toBe(
		[historyLine(app, 1), historyLine(app, 3), historyLine(api, 4), ""].join(
			"\n",
		),
	);
	expect(await readFile(workHistory, "utf8")).toBe(
		`${historyLine(other, 2)}\n`,
	);
});

test("ccp move-records --apply moves the directory's .claude.json projects and repo paths, over any the target has", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const api = join(app, "api");
	const other = join(harness.home, "src/other");
	const workState = join(profilePath(harness, "work"), ".claude.json");
	const clientState = join(profilePath(harness, "client-a"), ".claude.json");
	await writeFile(
		workState,
		JSON.stringify({
			oauthAccount: { emailAddress: "me@work.example" },
			projects: {
				[app]: { allowedTools: ["app"] },
				[api]: { allowedTools: ["api"] },
				[other]: { allowedTools: ["other"] },
			},
			githubRepoPaths: { "acme/app": [app, other], "acme/api": [api] },
		}),
	);
	await writeFile(
		clientState,
		JSON.stringify({
			oauthAccount: { emailAddress: "me@client-a.example" },
			projects: { [api]: { allowedTools: ["already-here"] } },
		}),
	);

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(result.stdout).toBe("work -> client-a  .claude.json (2 projects)\n");
	expect(JSON.parse(await readFile(clientState, "utf8"))).toEqual({
		oauthAccount: { emailAddress: "me@client-a.example" },
		projects: {
			[app]: { allowedTools: ["app"] },
			[api]: { allowedTools: ["api"] },
		},
		githubRepoPaths: { "acme/app": [app], "acme/api": [api] },
	});
	expect(JSON.parse(await readFile(workState, "utf8"))).toEqual({
		oauthAccount: { emailAddress: "me@work.example" },
		projects: { [other]: { allowedTools: ["other"] } },
		githubRepoPaths: { "acme/app": [other] },
	});
});

test("ccp move-records --path renames every record to the new path, cwd in transcripts included", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const moved = join(harness.home, "clients/a/app");
	const work = profilePath(harness, "work");
	const client = profilePath(harness, "client-a");
	await addTranscript(harness, "work", app, "s1");
	await addTranscript(harness, "work", join(app, "api"), "s2");
	const subagent = join(
		work,
		"projects",
		projectDirName(app),
		"s1/subagents/agent-1.jsonl",
	);
	await mkdir(dirname(subagent), { recursive: true });
	await writeFile(
		subagent,
		`${JSON.stringify({ cwd: join(app, "api"), note: "no cwd here" })}\n{"type":"summary"}\n`,
	);
	await writeFile(join(work, "history.jsonl"), `${historyLine(app, 1)}\n`);
	await writeFile(
		join(work, ".claude.json"),
		JSON.stringify({
			projects: { [app]: { allowedTools: ["app"] } },
			githubRepoPaths: { "acme/app": [app] },
		}),
	);

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--path",
		moved,
		"--apply",
	]);

	expect(result.exitCode).toBe(0);
	expect(result.stdout).toBe(
		[
			`work -> client-a  projects/${projectDirName(app)} as projects/${projectDirName(moved)}`,
			`work -> client-a  projects/${projectDirName(join(app, "api"))} as projects/${projectDirName(join(moved, "api"))}`,
			"work -> client-a  history.jsonl (1 line)",
			"work -> client-a  .claude.json (1 project)",
			"",
		].join("\n"),
	);
	const folder = join(client, "projects", projectDirName(moved));
	expect(await readFile(join(folder, "s1.jsonl"), "utf8")).toBe(
		[
			JSON.stringify({ type: "user", cwd: moved, sessionId: "s1" }),
			JSON.stringify({ type: "assistant", cwd: moved, sessionId: "s1" }),
			"",
		].join("\n"),
	);
	expect(
		await readFile(join(folder, "s1/subagents/agent-1.jsonl"), "utf8"),
	).toBe(
		`${JSON.stringify({ cwd: join(moved, "api"), note: "no cwd here" })}\n{"type":"summary"}\n`,
	);
	expect(
		await readdir(join(client, "projects", projectDirName(join(moved, "api")))),
	).toEqual(["s2.jsonl"]);
	expect(await readFile(join(client, "history.jsonl"), "utf8")).toBe(
		`${historyLine(moved, 1)}\n`,
	);
	expect(
		JSON.parse(await readFile(join(client, ".claude.json"), "utf8")),
	).toEqual({
		projects: { [moved]: { allowedTools: ["app"] } },
		githubRepoPaths: { "acme/app": [moved] },
	});
	expect(await readdir(join(work, "projects"))).toEqual([]);
});

test("ccp move-records --path renames records the target profile already holds under the old path", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const moved = join(harness.home, "clients/a/app");
	const client = profilePath(harness, "client-a");
	await addTranscript(harness, "client-a", app, "s1");
	await writeFile(join(client, "history.jsonl"), `${historyLine(app, 1)}\n`);

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--path",
		moved,
		"--apply",
	]);

	expect(result.stdout).toBe(
		[
			`client-a -> client-a  projects/${projectDirName(app)} as projects/${projectDirName(moved)}`,
			"client-a -> client-a  history.jsonl (1 line)",
			"",
		].join("\n"),
	);
	expect(await readdir(join(client, "projects"))).toEqual([
		projectDirName(moved),
	]);
	expect(await readFile(join(client, "history.jsonl"), "utf8")).toBe(
		`${historyLine(moved, 1)}\n`,
	);
});

test("ccp move-records --apply refuses while a claude session runs in the directory or below it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	const app = join(harness.home, "src/app");
	await addTranscript(harness, "work", app, "s1");
	await mkdir(join(app, "api"), { recursive: true });
	const realApi = await realpath(join(app, "api"));
	await runningProcesses(harness, [
		{ pid: 41, cwd: realApi, args: "-zsh" },
		{ pid: 42, cwd: realApi, args: "claude --settings overlay.json" },
	]);

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: a claude session (pid 42) runs in ${join(app, "api")}; quit it, then run this again\n`,
	);
	expect(await readdir(join(profilePath(harness, "work"), "projects"))).toEqual(
		[projectDirName(app)],
	);
});

test("ccp move-records refuses a profile that config.toml doesn't list or that has no dir yet", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	await addTranscript(harness, "work", app, "s1");

	const unlisted = await harness.run(["move-records", app, "--to", "nope"]);
	const missing = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(unlisted.exitCode).toBe(1);
	expect(unlisted.stderr).toBe("ccp: no profile 'nope' in config.toml\n");
	expect(missing.exitCode).toBe(1);
	expect(missing.stderr).toBe(
		"ccp: no profile dir for client-a; run 'ccp new client-a' first\n",
	);
	expect(await readdir(join(profilePath(harness, "work"), "projects"))).toEqual(
		[projectDirName(app)],
	);
});

test("ccp move-records warns when new sessions in the directory would still run under another profile", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	await addTranscript(harness, "work", app, "s1");

	const result = await harness.run(["move-records", app, "--to", "client-a"]);

	expect(result.stderr).toBe(
		[
			`New sessions in ${app} run under work. Run 'ccp bind client-a ${app}' to send them to client-a.`,
			"Dry run: nothing moved. Run again with --apply to move.",
			"",
		].join("\n"),
	);
});

test("ccp move-records --apply moves nothing when a file it would move already exists in the target", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(appBound);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	await addTranscript(harness, "work", app, "s0");
	await addTranscript(harness, "work", app, "s1");
	const kept = await addTranscript(harness, "client-a", app, "s1");
	await writeFile(kept, "client-a's own copy\n");

	const result = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: client-a already has projects/${projectDirName(app)}/s1.jsonl; nothing moved\n`,
	);
	expect(await readFile(kept, "utf8")).toBe("client-a's own copy\n");
	expect(
		(
			await readdir(
				join(profilePath(harness, "work"), "projects", projectDirName(app)),
			)
		).sort(),
	).toEqual(["s0.jsonl", "s1.jsonl"]);
});

test("ccp move-records moves a project dir with no transcript, such as one holding only memory, when its name is the directory's", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(appBound);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const sibling = join(harness.home, "src/app-b");
	await mkdir(sibling, { recursive: true });
	for (const dir of [app, sibling]) {
		const memory = join(
			profilePath(harness, "work"),
			"projects",
			projectDirName(dir),
			"memory",
		);
		await mkdir(memory, { recursive: true });
		await writeFile(join(memory, "MEMORY.md"), "");
	}

	const result = await harness.run(["move-records", app, "--to", "client-a"]);

	expect(result.stdout).toBe(
		`work -> client-a  projects/${projectDirName(app)}\n`,
	);
});

test("ccp move-records moves a project dir with no transcript below the directory by its name, and flags it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const org = join(harness.home, "src/org");
	const one = join(org, "one");
	const two = join(org, "two");
	await addTranscript(harness, "work", one, "s1");
	const memory = join(
		profilePath(harness, "work"),
		"projects",
		projectDirName(two),
		"memory",
	);
	await mkdir(memory, { recursive: true });
	await writeFile(join(memory, "MEMORY.md"), "notes\n");

	const dryRun = await harness.run(["move-records", org, "--to", "client-a"]);

	expect(dryRun.stdout).toBe(
		[
			`work -> client-a  projects/${projectDirName(one)}`,
			`work -> client-a  projects/${projectDirName(two)} (matched by name)`,
			"",
		].join("\n"),
	);
	expect(dryRun.stderr).toContain(
		"(matched by name): the dir has no transcript, so only its name ties it to the directory",
	);

	const refused = await harness.run([
		"move-records",
		org,
		"--to",
		"client-a",
		"--apply",
	]);

	expect(refused.exitCode).toBe(1);
	expect(refused.stderr).toContain(
		"ccp: 1 project dir matched by name; check the plan, then run again with --apply --include-name-matches; nothing moved",
	);
	expect(
		await readdir(join(profilePath(harness, "work"), "projects")),
	).toContain(projectDirName(two));

	const applied = await harness.run([
		"move-records",
		org,
		"--to",
		"client-a",
		"--apply",
		"--include-name-matches",
	]);

	expect(applied.exitCode).toBe(0);
	expect(
		await readFile(
			join(
				profilePath(harness, "client-a"),
				"projects",
				projectDirName(two),
				"memory/MEMORY.md",
			),
			"utf8",
		),
	).toBe("notes\n");
});

test("ccp move-records leaves out a sibling's memory-only project dir whose name extends the directory's, when the disk or the profile's records know the sibling", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(appBound);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const onDisk = join(harness.home, "src/app-c");
	const inHistory = join(harness.home, "src/app.d");
	const inState = join(harness.home, "src/app-e");
	const below = join(app, "f");
	const work = profilePath(harness, "work");
	await mkdir(onDisk, { recursive: true });
	await writeFile(
		join(work, "history.jsonl"),
		`${historyLine(inHistory, 1)}\n${historyLine(below, 2)}\n`,
	);
	await writeFile(
		join(work, ".claude.json"),
		JSON.stringify({ projects: { [inState]: {} } }),
	);
	for (const dir of [join(onDisk, "sub"), inHistory, inState, below]) {
		const memory = join(work, "projects", projectDirName(dir), "memory");
		await mkdir(memory, { recursive: true });
		await writeFile(join(memory, "MEMORY.md"), "");
	}

	const result = await harness.run(["move-records", app, "--to", "client-a"]);

	expect(result.stdout).toBe(
		[
			`work -> client-a  projects/${projectDirName(below)}`,
			"work -> client-a  history.jsonl (1 line)",
			"",
		].join("\n"),
	);
	expect(result.stderr).not.toContain("matched by name");
});

test("ccp move-records --path renames a project dir it matched by name", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const org = join(harness.home, "src/org");
	const moved = join(harness.home, "src/neworg");
	const memory = join(
		profilePath(harness, "work"),
		"projects",
		projectDirName(join(org, "two")),
		"memory",
	);
	await mkdir(memory, { recursive: true });
	await writeFile(join(memory, "MEMORY.md"), "");

	const result = await harness.run([
		"move-records",
		org,
		"--to",
		"client-a",
		"--path",
		moved,
	]);

	expect(result.stdout).toBe(
		`work -> client-a  projects/${projectDirName(join(org, "two"))} as projects/${projectDirName(join(moved, "two"))} (matched by name)\n`,
	);
});

test("ccp move-records refuses a --path inside the directory, or a directory inside the --path", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const app = join(harness.home, "src/app");

	const below = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--path",
		join(app, "inner"),
	]);
	const above = await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--path",
		join(harness.home, "src"),
	]);

	for (const result of [below, above]) {
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toMatch(
			/^ccp: can't move records between .+ and .+, since one holds the other\n$/,
		);
	}
});

test("ccp move-records --path rewrites cwd in transcripts for paths that hold a $", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const moved = join(harness.home, "src/$&-app");
	await addTranscript(harness, "work", app, "s1");

	await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--path",
		moved,
		"--apply",
	]);

	const transcript = join(
		profilePath(harness, "client-a"),
		"projects",
		projectDirName(moved),
		"s1.jsonl",
	);
	expect(await readFile(transcript, "utf8")).toContain(
		`"cwd":${JSON.stringify(moved)}`,
	);
});

test("ccp move-records moves the project dir named for the directory, even when its transcripts record an older path", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(appBound);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const older = join(harness.home, "old/app");
	const folder = join(
		profilePath(harness, "work"),
		"projects",
		projectDirName(app),
	);
	await mkdir(folder, { recursive: true });
	await writeFile(
		join(folder, "s1.jsonl"),
		`${JSON.stringify({ type: "user", cwd: older, sessionId: "s1" })}\n`,
	);

	const result = await harness.run(["move-records", app, "--to", "client-a"]);

	expect(result.stdout).toBe(
		`work -> client-a  projects/${projectDirName(app)}\n`,
	);
});

test("ccp move-records --path rewrites the top-level cwd of a transcript line that also holds a nested cwd", async () => {
	const line = (cwd: string) =>
		`{"serverClassifierContext":{"context":{"git_state":{"cwd":${JSON.stringify(cwd)}}}},"type":"user","cwd":${JSON.stringify(cwd)}}`;

	const { app, moved, transcript } = await moveTranscriptWithPath(line);

	expect(transcript).toBe(`${line(moved)}\n`);
	expect(transcript).not.toContain(app);
});

test("ccp move-records --path rewrites a transcript cwd below the moved directory", async () => {
	const line = (cwd: string) =>
		`{"type":"user","cwd":${JSON.stringify(join(cwd, "sub"))}}`;

	const { moved, transcript } = await moveTranscriptWithPath(line);

	expect(transcript).toBe(`${line(moved)}\n`);
});

test("ccp move-records --path leaves a transcript line alone when rewriting it would change its other bytes", async () => {
	const spaced = (cwd: string) =>
		`{"type": "user", "cwd": ${JSON.stringify(cwd)}}`;

	const { app, transcript } = await moveTranscriptWithPath(spaced);

	expect(transcript).toBe(`${spaced(app)}\n`);
});

/**
 * Moves `<home>/src/app` from `work` to `client-a` under `--path
 * <home>/clients/a/app`, with one transcript holding `line(app)`. Returns the
 * moved transcript's text.
 */
async function moveTranscriptWithPath(line: (cwd: string) => string) {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	const moved = join(harness.home, "clients/a/app");
	const folder = join(
		profilePath(harness, "work"),
		"projects",
		projectDirName(app),
	);
	await mkdir(folder, { recursive: true });
	await writeFile(join(folder, "s1.jsonl"), `${line(app)}\n`);

	await harness.run([
		"move-records",
		app,
		"--to",
		"client-a",
		"--path",
		moved,
		"--apply",
	]);

	const transcript = await readFile(
		join(
			profilePath(harness, "client-a"),
			"projects",
			projectDirName(moved),
			"s1.jsonl",
		),
		"utf8",
	);
	return { app, moved, transcript };
}

test("ccp move-records warns that new sessions would fail when the directory falls to a Mac default config.toml doesn't list", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[machines.mac-b]\ndefault = "missing"\n`,
	);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	await addTranscript(harness, "work", app, "s1");

	const result = await harness.run(["move-records", app, "--to", "client-a"], {
		machine: "mac-b",
	});

	expect(result.stderr).toBe(
		[
			`New sessions in ${app} would fail: the default profile 'missing' for this Mac, [machines.mac-b], is not in config.toml. Run 'ccp bind client-a ${app}' to send them to client-a.`,
			"Dry run: nothing moved. Run again with --apply to move.",
			"",
		].join("\n"),
	);
});
