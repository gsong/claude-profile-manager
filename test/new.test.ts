import { expect, test } from "bun:test";
import {
	lstat,
	mkdir,
	readdir,
	readlink,
	realpath,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createHarness, type Harness, twoProfiles } from "./harness.ts";

/** Makes files and directories in the shared ~/.claude. A trailing / makes a directory. */
async function addShared(harness: Harness, ...items: string[]) {
	for (const item of items) {
		const path = join(harness.home, ".claude", item);
		if (item.endsWith("/")) {
			await mkdir(path, { recursive: true });
		} else {
			await mkdir(join(path, ".."), { recursive: true });
			await writeFile(path, "");
		}
	}
}

/** Each symlink in a profile dir, mapped to its target. Other entries are left out. */
async function linksIn(dir: string): Promise<Record<string, string>> {
	const links: Record<string, string> = {};
	for (const name of await readdir(dir)) {
		if (!(await lstat(join(dir, name))).isSymbolicLink()) continue;
		links[name] = await readlink(join(dir, name));
	}
	return links;
}

test("ccp new links the standard shared items that exist in ~/.claude", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await addShared(
		harness,
		"CLAUDE.md",
		"settings.json",
		"skills/",
		"hooks/",
		"history.jsonl",
		"projects/",
	);
	const dir = join(harness.home, ".claude-profiles/work");
	const shared = join(harness.home, ".claude");

	const result = await harness.run(["new", "work"]);

	expect(result.exitCode).toBe(0);
	expect(result.stdout).toBe(`${dir}\n`);
	expect(result.stderr).toBe("Next: run 'ccp work' and log in with /login.\n");
	expect(await linksIn(dir)).toEqual({
		"CLAUDE.md": join(shared, "CLAUDE.md"),
		"settings.json": join(shared, "settings.json"),
		skills: join(shared, "skills"),
		hooks: join(shared, "hooks"),
	});
});

test("ccp new also links the extra items config.toml lists under shared", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`shared = ["references", "state"]\n${twoProfiles}`);
	await addShared(harness, "CLAUDE.md", "references/", "state/", "todos/");
	const shared = join(harness.home, ".claude");

	await harness.run(["new", "work"]);

	expect(await linksIn(join(harness.home, ".claude-profiles/work"))).toEqual({
		"CLAUDE.md": join(shared, "CLAUDE.md"),
		references: join(shared, "references"),
		state: join(shared, "state"),
	});
});

test("ccp new refuses a profile config.toml doesn't list, and makes nothing", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await addShared(harness, "CLAUDE.md");

	const result = await harness.run(["new", "client-b"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		"ccp: no profile 'client-b' in config.toml; add [profiles.client-b] with its org and label first\n",
	);
	expect(
		await readdir(join(harness.home, ".claude-profiles")).catch(() => []),
	).toEqual([]);
});

test("running ccp new again adds links for newly shared items and keeps the rest", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await addShared(harness, "CLAUDE.md");
	await harness.run(["new", "work"]);
	await addShared(harness, "skills/");
	const shared = join(harness.home, ".claude");

	const result = await harness.run(["new", "work"]);

	expect(result.exitCode).toBe(0);
	expect(await linksIn(join(harness.home, ".claude-profiles/work"))).toEqual({
		"CLAUDE.md": join(shared, "CLAUDE.md"),
		skills: join(shared, "skills"),
	});
});

test("ccp new lists profile paths that aren't the expected link, links the rest, and fails", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await addShared(harness, "CLAUDE.md", "settings.json", "skills/", "hooks/");
	const dir = join(harness.home, ".claude-profiles/work");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "settings.json"), "{}");
	await symlink("/elsewhere/skills", join(dir, "skills"));
	const shared = join(harness.home, ".claude");

	const result = await harness.run(["new", "work"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: these paths in ${dir} aren't links into ${shared}; move them aside and run ccp new again:\n  settings.json\n  skills\n`,
	);
	expect(await linksIn(dir)).toMatchObject({
		"CLAUDE.md": join(shared, "CLAUDE.md"),
		hooks: join(shared, "hooks"),
	});
});

test("ccp new without a name is a usage error", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	expect(await harness.run(["new"])).toMatchObject({
		exitCode: 2,
		stderr: "ccp: usage: ccp new <profile>\nRun 'ccp --help' for usage.\n",
	});
});

test.each([
	["bind"],
	["profile"],
	["move-records"],
	["install-shim"],
	["../escape"],
	["Work"],
	["-x"],
])("ccp new refuses the profile name %s", async (name) => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[profiles.${JSON.stringify(name)}]\norg = "o"\nlabel = "L"\n`,
	);

	const result = await harness.run(["new", name]);

	expect(result.exitCode).toBe(2);
	expect(result.stderr).toStartWith(
		`ccp: can't use '${name}' as a profile name; use lowercase letters, digits and dashes, and not a ccp command (new, bind, profile, migrate, move-records, install-shim)\n`,
	);
	expect(
		await readdir(join(harness.home, ".claude-profiles")).catch(() => []),
	).toEqual([]);
});

test("ccp new links a shared item below a subdirectory, making its parent", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`shared = ["plugins/known.json"]\n${twoProfiles}`);
	await addShared(harness, "plugins/known.json");
	const dir = join(harness.home, ".claude-profiles/work");

	const result = await harness.run(["new", "work"]);

	expect(result.exitCode).toBe(0);
	expect(await readlink(join(dir, "plugins/known.json"))).toBe(
		join(harness.home, ".claude/plugins/known.json"),
	);
});

test("ccp new treats an Object property name, such as constructor, as unlisted", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	const result = await harness.run(["new", "constructor"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toStartWith(
		"ccp: no profile 'constructor' in config.toml",
	);
});

/**
 * Makes ~/.claude/<item> a relative link to a file in a dotfiles repo, as stow
 * does, and gives the real path of that file.
 */
async function addStowedFile(harness: Harness, item: string): Promise<string> {
	const repoFile = join(harness.home, ".dotfiles/.claude", item);
	await mkdir(join(repoFile, ".."), { recursive: true });
	await writeFile(repoFile, "{}");
	await mkdir(join(harness.home, ".claude"), { recursive: true });
	await symlink(
		join("../.dotfiles/.claude", item),
		join(harness.home, ".claude", item),
	);
	return realpath(repoFile);
}

test("ccp new links a shared file that is itself a link straight to the real file", async () => {
	// Claude Code saves settings by resolving one link and renaming over the
	// path it finds. Through two links, that replaces ~/.claude/settings.json
	// with a plain file; through one, the save lands in the real file.
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const realSettings = await addStowedFile(harness, "settings.json");
	await addShared(harness, "skills/");
	const shared = join(harness.home, ".claude");

	const result = await harness.run(["new", "work"]);

	expect(result.exitCode).toBe(0);
	expect(await linksIn(join(harness.home, ".claude-profiles/work"))).toEqual({
		"settings.json": realSettings,
		skills: join(shared, "skills"),
	});
});

test("running ccp new again moves a file link that goes through ~/.claude to the real file", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const realSettings = await addStowedFile(harness, "settings.json");
	const dir = join(harness.home, ".claude-profiles/work");
	await mkdir(dir, { recursive: true });
	await symlink(
		join(harness.home, ".claude/settings.json"),
		join(dir, "settings.json"),
	);

	const result = await harness.run(["new", "work"]);

	expect(result.exitCode).toBe(0);
	expect(await readlink(join(dir, "settings.json"))).toBe(realSettings);
});
