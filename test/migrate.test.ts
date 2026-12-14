import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHarness, type Harness, twoProfiles } from "./harness.ts";

/** twoProfiles, with `src/client-a` bound to client-a. */
const withBinding = `${twoProfiles}
[bindings]
"src/client-a" = "client-a"
`;

/** Claude's project dir name for a path: each `/` and `.` becomes `-`. */
function projectDirName(path: string): string {
	return path.replace(/[/.]/g, "-");
}

/** Writes a transcript for session `id`, run in `cwd`, into the source dir's projects/. Gives its path. */
async function addTranscript(
	source: string,
	cwd: string,
	id: string,
): Promise<string> {
	const path = join(source, "projects", projectDirName(cwd), `${id}.jsonl`);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		`${JSON.stringify({ type: "user", cwd, sessionId: id })}\n`,
	);
	return path;
}

/** Makes the dirs `ccp new` would have made for each profile. */
async function makeProfiles(harness: Harness, ...names: string[]) {
	for (const name of names) {
		await mkdir(join(harness.home, ".claude-profiles", name), {
			recursive: true,
		});
	}
}

test("ccp migrate without --apply prints where each project goes and copies nothing", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const bound = join(harness.home, "src/client-a/app");
	const other = join(harness.home, "src/other");
	await addTranscript(source, bound, "s1");
	await addTranscript(source, other, "s2");

	const result = await harness.run(["migrate"]);

	expect(result.exitCode).toBe(0);
	expect(result.stdout).toBe(
		[
			`client-a  projects/${projectDirName(bound)}`,
			`work      projects/${projectDirName(other)}`,
			"",
		].join("\n"),
	);
	expect(result.stderr).toBe(
		"Dry run: nothing copied. Run 'ccp migrate --apply' to copy.\n",
	);
	expect(
		await readdir(join(harness.home, ".claude-profiles/client-a")),
	).toEqual([]);
});

test("ccp migrate --apply copies each project dir into its profile and keeps the source", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const bound = join(harness.home, "src/client-a");
	const transcript = await addTranscript(source, bound, "s1");
	const nested = join(dirname(transcript), "s1/subagents/agent-1.jsonl");
	await mkdir(dirname(nested), { recursive: true });
	await writeFile(nested, "{}\n");

	const result = await harness.run(["migrate", "--apply"]);

	expect(result.exitCode).toBe(0);
	expect(result.stderr).toBe("");
	const copied = join(
		harness.home,
		".claude-profiles/client-a/projects",
		projectDirName(bound),
	);
	expect(await readFile(join(copied, "s1.jsonl"), "utf8")).toBe(
		await readFile(transcript, "utf8"),
	);
	expect(
		await readFile(join(copied, "s1/subagents/agent-1.jsonl"), "utf8"),
	).toBe("{}\n");
	expect(await readdir(dirname(transcript))).toEqual(["s1", "s1.jsonl"]);
});

test("ccp migrate --apply keeps the newer copy when a file exists on both sides", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const cwd = join(harness.home, "src/other");
	const older = new Date("2026-01-01");
	const newer = new Date("2026-06-01");
	const sourceOld = await addTranscript(source, cwd, "kept-in-profile");
	const sourceNew = await addTranscript(source, cwd, "taken-from-source");
	await utimes(sourceOld, older, older);
	await utimes(sourceNew, newer, newer);
	const target = join(
		harness.home,
		".claude-profiles/work/projects",
		projectDirName(cwd),
	);
	await mkdir(target, { recursive: true });
	await writeFile(join(target, "kept-in-profile.jsonl"), "profile\n");
	await writeFile(join(target, "taken-from-source.jsonl"), "profile\n");
	await utimes(join(target, "kept-in-profile.jsonl"), newer, newer);
	await utimes(join(target, "taken-from-source.jsonl"), older, older);

	await harness.run(["migrate", "--apply"]);

	expect(await readFile(join(target, "kept-in-profile.jsonl"), "utf8")).toBe(
		"profile\n",
	);
	expect(await readFile(join(target, "taken-from-source.jsonl"), "utf8")).toBe(
		await readFile(sourceNew, "utf8"),
	);
});

test("ccp migrate --apply sends each session's file-history to its transcript's profile", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const bound = join(harness.home, "src/client-a");
	await addTranscript(source, bound, "s1");
	await mkdir(join(source, "file-history/s1"), { recursive: true });
	await writeFile(join(source, "file-history/s1/abc@v1"), "before\n");
	await mkdir(join(source, "file-history/orphan"), { recursive: true });

	const result = await harness.run(["migrate", "--apply"]);

	expect(result.stdout).toBe(
		[
			`client-a  projects/${projectDirName(bound)}`,
			"client-a  file-history/s1",
			"",
		].join("\n"),
	);
	expect(result.stderr).toBe(
		"Left behind, no transcript names their session: file-history/orphan\n",
	);
	expect(
		await readFile(
			join(harness.home, ".claude-profiles/client-a/file-history/s1/abc@v1"),
			"utf8",
		),
	).toBe("before\n");
	expect(await readdir(join(harness.home, ".claude-profiles/work"))).toEqual(
		[],
	);
});

test("ccp migrate matches a project dir with no transcript, such as one holding only memory, by its name", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const bound = projectDirName(join(harness.home, "src/client-a/tools.x"));
	const other = projectDirName(join(harness.home, "src/client-ab"));
	for (const name of [bound, other]) {
		await mkdir(join(source, "projects", name, "memory"), { recursive: true });
		await writeFile(join(source, "projects", name, "memory/MEMORY.md"), "");
	}

	const result = await harness.run(["migrate"]);

	expect(result.stdout).toBe(
		[`client-a  projects/${bound}`, `work      projects/${other}`, ""].join(
			"\n",
		),
	);
});

/** One history.jsonl line, as Claude writes it. */
function historyLine(project: string, timestamp: number): string {
	return JSON.stringify({ display: `at ${timestamp}`, timestamp, project });
}

test("ccp migrate --apply splits history.jsonl by project and merges it into each profile's history in time order", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const bound = join(harness.home, "src/client-a");
	const other = join(harness.home, "src/other");
	await mkdir(source, { recursive: true });
	await writeFile(
		join(source, "history.jsonl"),
		[
			historyLine(bound, 1),
			historyLine(other, 2),
			historyLine(bound, 3),
			historyLine(bound, 5),
			"",
		].join("\n"),
	);
	const profileHistory = join(
		harness.home,
		".claude-profiles/client-a/history.jsonl",
	);
	await writeFile(
		profileHistory,
		`${historyLine(bound, 4)}\n${historyLine(bound, 5)}\n`,
	);

	const result = await harness.run(["migrate", "--apply"]);

	expect(result.stdout).toBe(
		[
			"client-a  history.jsonl (3 lines)",
			"work      history.jsonl (1 line)",
			"",
		].join("\n"),
	);
	expect(await readFile(profileHistory, "utf8")).toBe(
		[1, 3, 4, 5].map((t) => `${historyLine(bound, t)}\n`).join(""),
	);
	expect(
		await readFile(
			join(harness.home, ".claude-profiles/work/history.jsonl"),
			"utf8",
		),
	).toBe(`${historyLine(other, 2)}\n`);
});

test("ccp migrate --apply adds .claude.json projects and repo paths to each profile, keeping what the profile has", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const bound = join(harness.home, "src/client-a");
	const boundToo = join(harness.home, "src/client-a/api");
	const other = join(harness.home, "src/other");
	await writeFile(
		join(harness.home, ".claude.json"),
		JSON.stringify({
			oauthAccount: { emailAddress: "old@example.com" },
			projects: {
				[bound]: { allowedTools: ["from-source"] },
				[boundToo]: { allowedTools: ["api"] },
				[other]: { allowedTools: ["other"] },
			},
			githubRepoPaths: {
				"acme/app": [bound, other],
			},
		}),
	);
	const profileState = join(
		harness.home,
		".claude-profiles/client-a/.claude.json",
	);
	await writeFile(
		profileState,
		JSON.stringify({
			oauthAccount: { emailAddress: "me@client-a.example" },
			projects: { [bound]: { allowedTools: ["from-profile"] } },
			githubRepoPaths: { "acme/app": [boundToo] },
		}),
	);

	const result = await harness.run(["migrate", "--apply"]);

	expect(result.stdout).toBe(
		[
			"client-a  .claude.json (2 projects)",
			"work      .claude.json (1 project)",
			"",
		].join("\n"),
	);
	expect(JSON.parse(await readFile(profileState, "utf8"))).toEqual({
		oauthAccount: { emailAddress: "me@client-a.example" },
		projects: {
			[bound]: { allowedTools: ["from-profile"] },
			[boundToo]: { allowedTools: ["api"] },
		},
		githubRepoPaths: { "acme/app": [boundToo, bound] },
	});
	expect(
		JSON.parse(
			await readFile(
				join(harness.home, ".claude-profiles/work/.claude.json"),
				"utf8",
			),
		),
	).toEqual({
		projects: { [other]: { allowedTools: ["other"] } },
		githubRepoPaths: { "acme/app": [other] },
	});
});

test("ccp migrate --from reads another config dir and the .claude.json inside it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.dir, "volume-copy");
	const cwd = join(harness.home, "src/other");
	await addTranscript(source, cwd, "s1");
	await writeFile(
		join(source, ".claude.json"),
		JSON.stringify({ projects: { [cwd]: {} } }),
	);
	await addTranscript(join(harness.home, ".claude"), cwd, "not-this-one");

	const result = await harness.run(["migrate", "--from", source, "--apply"]);

	expect(result.stdout).toBe(
		[
			`work      projects/${projectDirName(cwd)}`,
			"work      .claude.json (1 project)",
			"",
		].join("\n"),
	);
	expect(
		await readdir(
			join(harness.home, ".claude-profiles/work/projects", projectDirName(cwd)),
		),
	).toEqual(["s1.jsonl"]);
});

test("ccp migrate rejects an argument it doesn't know", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);

	const result = await harness.run(["migrate", "--force"]);

	expect(result.exitCode).toBe(2);
	expect(result.stderr).toBe(
		"ccp: usage: ccp migrate [--from <dir>] [--apply]\nRun 'ccp --help' for usage.\n",
	);
});

test("ccp migrate --apply copies nothing when a receiving profile has no dir yet", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(withBinding);
	await makeProfiles(harness, "work");
	const source = join(harness.home, ".claude");
	await addTranscript(source, join(harness.home, "src/other"), "s1");
	await addTranscript(source, join(harness.home, "src/client-a"), "s2");

	const result = await harness.run(["migrate", "--apply"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		"ccp: no profile dir for client-a; run 'ccp new client-a' first\n",
	);
	expect(await readdir(join(harness.home, ".claude-profiles/work"))).toEqual(
		[],
	);
});

test("ccp migrate sends unbound records to this Mac's default, not the top-level one", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[machines.mac-b]\ndefault = "client-a"\n\n[bindings]\n"src/work" = "work"\n`,
	);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	const bound = join(harness.home, "src/work");
	const other = join(harness.home, "src/other");
	await addTranscript(source, bound, "s1");
	await addTranscript(source, other, "s2");
	const memoryOnly = projectDirName(join(harness.home, "scratch"));
	await mkdir(join(source, "projects", memoryOnly, "memory"), {
		recursive: true,
	});
	await writeFile(join(source, "history.jsonl"), `${historyLine(other, 1)}\n`);

	const result = await harness.run(["migrate"], { machine: "mac-b" });

	expect(result.stdout).toBe(
		[
			`client-a  projects/${memoryOnly}`,
			`client-a  projects/${projectDirName(other)}`,
			`work      projects/${projectDirName(bound)}`,
			"client-a  history.jsonl (1 line)",
			"",
		].join("\n"),
	);
});

test("ccp migrate refuses, before planning, when unbound records would go to a Mac default that config.toml doesn't list", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[machines.mac-b]\ndefault = "missing"\n`,
	);
	await makeProfiles(harness, "work", "client-a");
	const source = join(harness.home, ".claude");
	await addTranscript(source, join(harness.home, "src/other"), "s1");

	const result = await harness.run(["migrate"], { machine: "mac-b" });

	expect(result.exitCode).toBe(1);
	expect(result.stdout).toBe("");
	expect(result.stderr).toBe(
		"ccp: the default profile 'missing' for this Mac, [machines.mac-b], is not in config.toml\n",
	);
});
