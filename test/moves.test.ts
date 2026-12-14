import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createHarness, type Harness, twoProfiles } from "./harness.ts";

/** Claude's project dir name for a path: each `/` and `.` becomes `-`. */
function projectDirName(path: string): string {
	return path.replace(/[/.]/g, "-");
}

/** A profile's dir in the harness home. */
function profilePath(harness: Harness, profile: string): string {
	return join(harness.home, ".claude-profiles", profile);
}

/** The source dir migrate reads by default. */
function source(harness: Harness): string {
	return join(harness.home, ".claude");
}

/** Makes the dirs `ccp new` would have made for each profile. */
async function makeProfiles(harness: Harness, ...names: string[]) {
	for (const name of names) {
		await mkdir(profilePath(harness, name), { recursive: true });
	}
}

/** Fakes lsof and ps so that no claude process runs anywhere. */
async function noSessions(harness: Harness) {
	await harness.addProgram("real-bin", "lsof");
	await harness.addProgram("real-bin", "ps");
}

/** Writes a transcript for session `id`, run in `cwd`, into `dir`'s projects/. Gives its path. */
async function addTranscript(
	dir: string,
	cwd: string,
	id: string,
): Promise<string> {
	const path = join(dir, "projects", projectDirName(cwd), `${id}.jsonl`);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		`${JSON.stringify({ type: "user", cwd, sessionId: id })}\n`,
	);
	return path;
}

/** One history.jsonl line for `project`. */
function historyLine(project: string, timestamp: number): string {
	return JSON.stringify({ display: "hi", timestamp, project });
}

/** Every file under the profile dirs, by path relative to home, with its text. */
async function profileFiles(harness: Harness): Promise<Map<string, string>> {
	const root = join(harness.home, ".claude-profiles");
	const files = new Map<string, string>();
	for (const entry of await readdir(root, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (entry.isDirectory()) continue;
		const path = join(entry.parentPath, entry.name);
		files.set(relative(harness.home, path), await readFile(path, "utf8"));
	}
	return files;
}

/** Runs ccp and fails the test unless it exits 0. */
async function ok(harness: Harness, args: string[]) {
	const result = await harness.run(args);
	expect(result.stderr).not.toContain("ccp:");
	expect(result.exitCode).toBe(0);
	return result;
}

/**
 * The issue's repro: ~/.claude holds a transcript, a history line and
 * .claude.json entries for `src/old/app`. Migrate copies them to work, then
 * move-records moves them to client-a under `src/new/app`.
 */
async function migrateThenMove(harness: Harness) {
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const old = join(harness.home, "src/old/app");
	const moved = join(harness.home, "src/new/app");
	await addTranscript(source(harness), old, "s1");
	await writeFile(
		join(source(harness), "history.jsonl"),
		`${historyLine(old, 1)}\n`,
	);
	await writeFile(
		join(harness.home, ".claude.json"),
		JSON.stringify({
			projects: { [old]: { hasTrustDialogAccepted: true } },
			githubRepoPaths: { "me/app": [old] },
		}),
	);
	await ok(harness, ["migrate", "--apply"]);
	await ok(harness, [
		"move-records",
		"src/old/app",
		"--to",
		"client-a",
		"--path",
		"src/new/app",
		"--apply",
	]);
	return { old, moved };
}

test("a migrate rerun after move-records leaves the moved records in the move's profile and changes no file", async () => {
	await using harness = await createHarness();
	const { old, moved } = await migrateThenMove(harness);
	const before = await profileFiles(harness);

	await ok(harness, ["migrate", "--apply"]);

	expect(await profileFiles(harness)).toEqual(before);
	expect(await readdir(join(profilePath(harness, "work"), "projects"))).toEqual(
		[],
	);
	expect(
		await readdir(join(profilePath(harness, "client-a"), "projects")),
	).toEqual([projectDirName(moved)]);
	const work = JSON.parse(
		await readFile(join(profilePath(harness, "work"), ".claude.json"), "utf8"),
	);
	expect(work.projects).toEqual({});
	expect(work.githubRepoPaths).toEqual({});
	expect(
		await readFile(join(profilePath(harness, "work"), "history.jsonl"), "utf8"),
	).toBe("");
	expect(
		await readFile(
			join(profilePath(harness, "client-a"), "history.jsonl"),
			"utf8",
		),
	).toBe(`${historyLine(moved, 1)}\n`);
	expect(JSON.stringify([...before])).not.toContain(old);
});

test("move-records --apply records the move in config.toml, and a dry run doesn't", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const args = ["move-records", "src/old/app", "--to", "client-a"];
	const moved = ["--path", "src/new/app"];

	await ok(harness, [...args, ...moved]);
	expect(await harness.readConfig()).toBe(twoProfiles);

	await ok(harness, [...args, ...moved, "--apply"]);
	expect(await harness.readConfig()).toBe(
		`${twoProfiles}\n[moves]\n"src/old/app" = { to = "src/new/app", profile = "client-a" }\n`,
	);
});

test("move-records without --path records a move to the same path, and migrate follows it over the binding", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}
[bindings]
"src" = "work"
"src/app" = "work"
`);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const app = join(harness.home, "src/app");
	await addTranscript(source(harness), app, "s1");

	await ok(harness, ["move-records", "src/app", "--to", "client-a", "--apply"]);
	expect(await harness.readConfig()).toContain(
		`"src/app" = { to = "src/app", profile = "client-a" }`,
	);
	const result = await ok(harness, ["migrate", "--apply"]);

	expect(result.stdout).toBe(`client-a  projects/${projectDirName(app)}\n`);
	expect(
		await readdir(join(profilePath(harness, "client-a"), "projects")),
	).toEqual([projectDirName(app)]);
	expect(await readdir(profilePath(harness, "work"))).toEqual([]);
});

test("migrate sends lines added under the old path after a move to the move's profile, under the new path", async () => {
	await using harness = await createHarness();
	const { old, moved } = await migrateThenMove(harness);
	const transcript = join(
		source(harness),
		"projects",
		projectDirName(old),
		"s1.jsonl",
	);
	const later = JSON.stringify({
		type: "assistant",
		cwd: old,
		sessionId: "s1",
	});
	await writeFile(
		transcript,
		`${await readFile(transcript, "utf8")}${later}\n`,
	);
	const fresh = await addTranscript(source(harness), join(old, "api"), "s2");
	await writeFile(
		join(source(harness), "history.jsonl"),
		`${historyLine(old, 1)}\n${historyLine(join(old, "api"), 2)}\n`,
	);
	const before = await readFile(fresh, "utf8");

	const result = await ok(harness, ["migrate", "--apply"]);

	expect(result.stdout).toContain(
		`client-a  projects/${projectDirName(join(old, "api"))} as projects/${projectDirName(join(moved, "api"))}\n`,
	);
	const client = profilePath(harness, "client-a");
	expect(
		await readFile(
			join(client, "projects", projectDirName(moved), "s1.jsonl"),
			"utf8",
		),
	).toBe(
		[
			JSON.stringify({ type: "user", cwd: moved, sessionId: "s1" }),
			JSON.stringify({ type: "assistant", cwd: moved, sessionId: "s1" }),
			"",
		].join("\n"),
	);
	expect(
		await readFile(
			join(client, "projects", projectDirName(join(moved, "api")), "s2.jsonl"),
			"utf8",
		),
	).toBe(
		`${JSON.stringify({ type: "user", cwd: join(moved, "api"), sessionId: "s2" })}\n`,
	);
	expect(await readFile(join(client, "history.jsonl"), "utf8")).toBe(
		`${historyLine(moved, 1)}\n${historyLine(join(moved, "api"), 2)}\n`,
	);
	expect(await readdir(join(profilePath(harness, "work"), "projects"))).toEqual(
		[],
	);
	expect(await readFile(fresh, "utf8")).toBe(before);
});

test("migrate follows chained moves to the last one", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}
[moves]
"src/a" = { to = "src/b", profile = "work" }
"src/b" = { to = "src/c", profile = "client-a" }
`);
	await makeProfiles(harness, "work", "client-a");
	const a = join(harness.home, "src/a");
	const c = join(harness.home, "src/c");
	await addTranscript(source(harness), a, "s1");
	await writeFile(
		join(source(harness), "history.jsonl"),
		`${historyLine(a, 1)}\n`,
	);
	await writeFile(
		join(harness.home, ".claude.json"),
		JSON.stringify({
			projects: { [a]: { trusted: true } },
			githubRepoPaths: { "me/a": [a] },
		}),
	);

	const result = await ok(harness, ["migrate", "--apply"]);

	expect(result.stdout).toBe(
		[
			`client-a  projects/${projectDirName(a)} as projects/${projectDirName(c)}`,
			"client-a  history.jsonl (1 line)",
			"client-a  .claude.json (1 project)",
			"",
		].join("\n"),
	);
	const client = profilePath(harness, "client-a");
	expect(
		await readFile(
			join(client, "projects", projectDirName(c), "s1.jsonl"),
			"utf8",
		),
	).toContain(JSON.stringify(c));
	expect(await readFile(join(client, "history.jsonl"), "utf8")).toBe(
		`${historyLine(c, 1)}\n`,
	);
	const state = JSON.parse(
		await readFile(join(client, ".claude.json"), "utf8"),
	);
	expect(state.projects).toEqual({ [c]: { trusted: true } });
	expect(state.githubRepoPaths).toEqual({ "me/a": [c] });
});

test("move-records refuses a move that would close a loop, and moves nothing", async () => {
	await using harness = await createHarness();
	const config = `${twoProfiles}
[moves]
"src/a" = { to = "src/b", profile = "work" }
"src/b" = { to = "src/c", profile = "work" }
`;
	await harness.writeConfig(config);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const c = join(harness.home, "src/c");
	const transcript = await addTranscript(profilePath(harness, "work"), c, "s1");

	const result = await harness.run([
		"move-records",
		"src/c",
		"--to",
		"client-a",
		"--path",
		"src/a",
		"--apply",
	]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toContain("loop");
	expect(result.stderr).toContain("nothing moved");
	expect(await harness.readConfig()).toBe(config);
	expect(await readFile(transcript, "utf8")).toContain(JSON.stringify(c));
	expect(await readdir(profilePath(harness, "client-a"))).toEqual([]);
});

test("move-records treats a target file equal to the renamed source as moved, and deletes the source copy", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const old = join(harness.home, "src/old/app");
	const moved = join(harness.home, "src/new/app");
	const duplicate = await addTranscript(
		profilePath(harness, "work"),
		old,
		"s1",
	);
	const target = await addTranscript(
		profilePath(harness, "client-a"),
		moved,
		"s1",
	);
	const before = await readFile(target, "utf8");

	const result = await ok(harness, [
		"move-records",
		"src/old/app",
		"--to",
		"client-a",
		"--path",
		"src/new/app",
		"--apply",
	]);

	expect(result.exitCode).toBe(0);
	expect(await readFile(target, "utf8")).toBe(before);
	expect(await Bun.file(duplicate).exists()).toBe(false);
	expect(await readdir(join(profilePath(harness, "work"), "projects"))).toEqual(
		[],
	);
});

test("migrate never changes the source dir, moves or not", async () => {
	await using harness = await createHarness();
	const { old } = await migrateThenMove(harness);
	await addTranscript(source(harness), join(old, "api"), "s2");
	const snapshot = async () => {
		const files = new Map<string, string>();
		for (const entry of await readdir(source(harness), {
			recursive: true,
			withFileTypes: true,
		})) {
			if (entry.isDirectory()) continue;
			const path = join(entry.parentPath, entry.name);
			files.set(path, await readFile(path, "utf8"));
		}
		files.set(
			"state",
			await readFile(join(harness.home, ".claude.json"), "utf8"),
		);
		return files;
	};
	const before = await snapshot();

	await ok(harness, ["migrate", "--apply"]);

	expect(await snapshot()).toEqual(before);
});

test("migrate leaves a dashed sibling of a moved path, whose dir has the same name, where its own cwd belongs", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}
[moves]
"src/old/app" = { to = "src/new/app", profile = "client-a" }
`);
	await makeProfiles(harness, "work", "client-a");
	const sibling = join(harness.home, "src/old-app");
	await addTranscript(source(harness), sibling, "s9");

	const result = await ok(harness, ["migrate", "--apply"]);

	expect(result.stdout).toBe(`work      projects/${projectDirName(sibling)}\n`);
	expect(
		await readFile(
			join(
				profilePath(harness, "work"),
				"projects",
				projectDirName(sibling),
				"s9.jsonl",
			),
			"utf8",
		),
	).toContain(JSON.stringify(sibling));
	expect(await readdir(profilePath(harness, "client-a"))).toEqual([]);
});

test("migrate splits a dir shared by a moved path and its dashed sibling, by each transcript's cwd", async () => {
	await using harness = await createHarness();
	const { moved } = await migrateThenMove(harness);
	const sibling = join(harness.home, "src/old-app");
	await addTranscript(source(harness), sibling, "s9");
	await mkdir(join(source(harness), "file-history", "s9"), { recursive: true });
	await writeFile(join(source(harness), "file-history", "s9", "f"), "x");
	await writeFile(
		join(source(harness), "history.jsonl"),
		`${historyLine(join(harness.home, "src/old/app"), 1)}\n${historyLine(sibling, 2)}\n`,
	);

	await ok(harness, ["migrate", "--apply"]);

	const work = profilePath(harness, "work");
	const client = profilePath(harness, "client-a");
	expect(
		await readdir(join(work, "projects", projectDirName(sibling))),
	).toEqual(["s9.jsonl"]);
	expect(await readdir(join(work, "file-history"))).toEqual(["s9"]);
	expect(
		await readdir(join(client, "projects", projectDirName(moved))),
	).toEqual(["s1.jsonl"]);
	expect(await readFile(join(work, "history.jsonl"), "utf8")).toBe(
		`${historyLine(sibling, 2)}\n`,
	);
});

test("move-records refuses a move onto a path that a recorded move moved away from, and moves nothing", async () => {
	await using harness = await createHarness();
	const config = `${twoProfiles}
[moves]
"src/app" = { to = "src/app-old", profile = "client-a" }
`;
	await harness.writeConfig(config);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);
	const fresh = join(harness.home, "src/app-new");
	const transcript = await addTranscript(
		profilePath(harness, "work"),
		fresh,
		"s2",
	);

	const result = await harness.run([
		"move-records",
		"src/app-new",
		"--to",
		"work",
		"--path",
		"src/app",
		"--apply",
	]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toContain(`"src/app"`);
	expect(result.stderr).toContain("nothing moved");
	expect(await harness.readConfig()).toBe(config);
	expect(await readFile(transcript, "utf8")).toContain(JSON.stringify(fresh));
});

test("move-records still records a move of moved records further on", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}
[moves]
"src/a" = { to = "src/b", profile = "work" }
`);
	await makeProfiles(harness, "work", "client-a");
	await noSessions(harness);

	await ok(harness, [
		"move-records",
		"src/b",
		"--to",
		"client-a",
		"--path",
		"src/c",
		"--apply",
	]);

	expect(await harness.readConfig()).toContain(
		`"src/b" = { to = "src/c", profile = "client-a" }`,
	);
});

for (const entry of [
	`"src/x" = "client-a"`,
	`"src/x" = { profile = "client-a" }`,
	`"src/x" = { to = "src/y" }`,
	`"src/x" = { to = "src/y", profile = "nobody" }`,
]) {
	test(`migrate and move-records reject a bad [moves] entry: ${entry}`, async () => {
		await using harness = await createHarness();
		await harness.writeConfig(`${twoProfiles}\n[moves]\n${entry}\n`);
		await makeProfiles(harness, "work", "client-a");
		await noSessions(harness);

		for (const args of [
			["migrate"],
			["move-records", "src/a", "--to", "client-a"],
		]) {
			const result = await harness.run(args);
			expect(result.exitCode).toBe(1);
			expect(result.stderr).toContain("ccp:");
			expect(result.stderr).toContain(`"src/x"`);
			expect(result.stderr).toContain("config.toml");
			expect(result.stderr).not.toContain("TypeError");
		}
	});
}

test("migrate keeps the .claude.json entry already at a move's new path over the old path's", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}
[bindings]
"src/b" = "client-a"

[moves]
"src/a" = { to = "src/b", profile = "client-a" }
`);
	await makeProfiles(harness, "work", "client-a");
	const a = join(harness.home, "src/a");
	const b = join(harness.home, "src/b");
	await writeFile(
		join(harness.home, ".claude.json"),
		JSON.stringify({ projects: { [b]: { keep: true }, [a]: { keep: false } } }),
	);

	await ok(harness, ["migrate", "--apply"]);

	const state = JSON.parse(
		await readFile(
			join(profilePath(harness, "client-a"), ".claude.json"),
			"utf8",
		),
	);
	expect(state.projects).toEqual({ [b]: { keep: true } });
});
