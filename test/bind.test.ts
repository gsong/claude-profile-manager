import { expect, test } from "bun:test";
import { mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { createHarness, type Harness, twoProfiles } from "./harness.ts";

/** Makes a directory under the harness home and gives its path. */
async function project(harness: Harness, relative: string): Promise<string> {
	const path = join(harness.home, relative);
	await mkdir(path, { recursive: true });
	return path;
}

test("ccp bind adds a [bindings] table for the current directory, keeping the rest of config.toml", async () => {
	await using harness = await createHarness();
	const original = `# my profiles\n${twoProfiles}`;
	await harness.writeConfig(original);
	const cwd = await project(harness, "src/client-a");

	const result = await harness.run(["bind", "client-a"], { cwd });

	expect(result.exitCode).toBe(0);
	expect(result.stdout).toBe("~/src/client-a: client-a\n");
	expect(await harness.readConfig()).toBe(
		`${original}\n[bindings]\n"src/client-a" = "client-a"\n`,
	);
	const start = await harness.run([], { invokedAs: "claude", cwd });
	expect(start.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("ccp bind adds the line inside an existing [bindings] table, even with a table after it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`default = "work"

[bindings]
# client work
"src/old" = "work"

[profiles.work]
org = "org-work"
label = "Work"

[profiles.client-a]
org = "org-a"
label = "Client A"
`);
	const cwd = await project(harness, "src/client-a");

	await harness.run(["bind", "client-a"], { cwd });

	expect(await harness.readConfig()).toBe(`default = "work"

[bindings]
# client work
"src/old" = "work"
"src/client-a" = "client-a"

[profiles.work]
org = "org-work"
label = "Work"

[profiles.client-a]
org = "org-a"
label = "Client A"
`);
});

test("ccp bind on an already bound directory replaces that binding and says so", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[bindings]\n"src/client-a" = "work"  # oops\n"src/other" = "work"\n`,
	);
	const cwd = await project(harness, "src/client-a");

	const result = await harness.run(["bind", "client-a"], { cwd });

	expect(result.stdout).toBe("~/src/client-a: was work, now client-a\n");
	expect(await harness.readConfig()).toBe(
		`${twoProfiles}\n[bindings]\n"src/client-a" = "client-a"\n"src/other" = "work"\n`,
	);
});

test.each([
	["outside home", "/tmp"],
	["home itself", "."],
])(
	"ccp bind refuses a directory %s and leaves config.toml alone",
	async (_, dir) => {
		await using harness = await createHarness();
		await harness.writeConfig(twoProfiles);

		const result = await harness.run(["bind", "client-a", dir]);

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toMatch(
			/^ccp: can't bind .+: a binding must be a directory below ~\n$/,
		);
		expect(await harness.readConfig()).toBe(twoProfiles);
	},
);

test("ccp bind refuses an edit that wouldn't parse as the binding, and leaves config.toml alone", async () => {
	await using harness = await createHarness();
	// A top-level inline table, which ccp's line edit can't extend.
	const original = `bindings = { "src/old" = "work" }\n${twoProfiles}`;
	await harness.writeConfig(original);
	const cwd = await project(harness, "src/client-a");

	const result = await harness.run(["bind", "client-a"], { cwd });

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: couldn't add the binding to config.toml safely; add "src/client-a" = "client-a" under [bindings] by hand\n`,
	);
	expect(await harness.readConfig()).toBe(original);
});

test("ccp bind to the profile a directory already has changes nothing", async () => {
	await using harness = await createHarness();
	const original = `${twoProfiles}\n[bindings]\n"src/client-a" = "client-a" # keep\n`;
	await harness.writeConfig(original);
	const cwd = await project(harness, "src/client-a");

	const result = await harness.run(["bind", "client-a"], { cwd });

	expect(result).toMatchObject({
		exitCode: 0,
		stdout: "~/src/client-a: client-a, unchanged\n",
	});
	expect(await harness.readConfig()).toBe(original);
});

test("ccp bind without a profile is a usage error", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	expect(await harness.run(["bind"])).toMatchObject({
		exitCode: 2,
		stderr:
			"ccp: usage: ccp bind <profile> [dir]\nRun 'ccp --help' for usage.\n",
	});
});

test("ccp bind to a profile config.toml doesn't list is an error", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const cwd = await project(harness, "src/x");

	const result = await harness.run(["bind", "nope"], { cwd });

	expect(result).toMatchObject({
		exitCode: 1,
		stderr: "ccp: no profile 'nope' in config.toml\n",
	});
	expect(await harness.readConfig()).toBe(twoProfiles);
});

test("ccp bind through a symlinked directory records the real directory, which the shim sees", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await project(harness, "src/client-a");
	await symlink(join(harness.home, "src/client-a"), join(harness.home, "ca"));

	const result = await harness.run(["bind", "client-a", "ca"]);

	expect(result.stdout).toBe("~/src/client-a: client-a\n");
	const start = await harness.run([], {
		invokedAs: "claude",
		cwd: await realpath(join(harness.home, "ca")),
	});
	expect(start.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("ccp bind refuses a directory that doesn't exist", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	const result = await harness.run(["bind", "client-a", "src/nope"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: can't bind ${join(harness.home, "src/nope")}: no such directory\n`,
	);
	expect(await harness.readConfig()).toBe(twoProfiles);
});
