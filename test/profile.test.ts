import { expect, test } from "bun:test";
import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHarness, type Harness, twoProfiles } from "./harness.ts";

const bound = `${twoProfiles}
[bindings]
"src" = "work"
"src/client-a" = "client-a"
`;

/** Makes a directory under the harness home and gives its path. */
async function project(harness: Harness, relative: string): Promise<string> {
	const path = join(harness.home, relative);
	await mkdir(path, { recursive: true });
	return path;
}

test.each([
	["the longest binding", "src/client-a/app", "client-a"],
	["a shorter binding", "src/other", "work"],
	["the default when unbound", "notes", "work"],
])(
	"ccp profile prints %s, as a claude start there uses",
	async (_, dir, name) => {
		await using harness = await createHarness();
		await harness.writeConfig(bound);
		const cwd = await project(harness, dir);

		expect(await harness.run(["profile"], { cwd })).toMatchObject({
			exitCode: 0,
			stdout: `${name}\n`,
			stderr: "",
		});
		expect((await harness.run(["profile", dir])).stdout).toBe(`${name}\n`);
		const start = await harness.run([], { invokedAs: "claude", cwd });
		expect(start.exec?.env.CCP_PROFILE).toBe(name);
	},
);

test("ccp profile uses this Mac's default only on the Mac that sets it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[machines.mac-b]\ndefault = "client-a"\n`,
	);

	const here = await harness.run(["profile"], { machine: "mac-a" });
	const there = await harness.run(["profile"], { machine: "mac-b" });

	expect(here.stdout).toBe("work\n");
	expect(there.stdout).toBe("client-a\n");
});

test("ccp profile ignores a set CLAUDE_CONFIG_DIR", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(bound);

	for (const dir of [".claude-profiles/client-a", "elsewhere"]) {
		const env = { CLAUDE_CONFIG_DIR: join(harness.home, dir) };
		const result = await harness.run(["profile"], { env });
		expect(result.stdout).toBe("work\n");
	}
});

test("ccp profile ignores recorded moves, as a claude start does", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${bound}\n[moves]\n"src/old" = { to = "src/client-a", profile = "client-a" }\n`,
	);
	const cwd = await project(harness, "src/old");

	expect((await harness.run(["profile"], { cwd })).stdout).toBe("work\n");
	const start = await harness.run([], { invokedAs: "claude", cwd });
	expect(start.exec?.env.CCP_PROFILE).toBe("work");
});

test("ccp profile follows a symlink to the real directory, which the shim sees", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(bound);
	const real = await project(harness, "src/client-a");
	await symlink(real, join(harness.home, "ca"));

	expect((await harness.run(["profile", "ca"])).stdout).toBe("client-a\n");
	const start = await harness.run([], {
		invokedAs: "claude",
		cwd: await realpath(join(harness.home, "ca")),
	});
	expect(start.exec?.env.CCP_PROFILE).toBe("client-a");
});

test.each(["src/nope", "file"])(
	"ccp profile refuses %s, which isn't a directory, and prints nothing on stdout",
	async (dir) => {
		await using harness = await createHarness();
		await harness.writeConfig(bound);
		await writeFile(join(harness.home, "file"), "");

		expect(await harness.run(["profile", dir])).toMatchObject({
			exitCode: 1,
			stdout: "",
			stderr: `ccp: no such directory: ${join(harness.home, dir)}\n`,
		});
	},
);

test.each([
	["an empty dir", [""]],
	["a second dir", ["src/client-a", "extra"]],
])("ccp profile with %s is a usage error", async (_, args) => {
	await using harness = await createHarness();
	await harness.writeConfig(bound);
	await project(harness, "src/client-a");

	expect(await harness.run(["profile", ...args])).toMatchObject({
		exitCode: 2,
		stdout: "",
		stderr: "ccp: usage: ccp profile [dir]\nRun 'ccp --help' for usage.\n",
	});
});

test("ccp profile fails when the default isn't listed", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles.replace('"work"', '"gone"'));

	expect(await harness.run(["profile"])).toMatchObject({
		exitCode: 1,
		stdout: "",
		stderr: "ccp: the default profile 'gone' is not in config.toml\n",
	});
});
