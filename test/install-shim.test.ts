import { expect, test } from "bun:test";
import { mkdir, readlink, symlink } from "node:fs/promises";
import { join } from "node:path";
import { createHarness } from "./harness.ts";

test("install-shim links claude to ccp in the default dir and says how to put it on PATH", async () => {
	await using harness = await createHarness();
	const shim = join(harness.home, ".local/share/ccp/bin/claude");

	const result = await harness.run(["install-shim"]);

	expect(result.exitCode).toBe(0);
	expect(await readlink(shim)).toBe(harness.self);
	expect(result.stdout).toBe(`${shim}\n`);
	expect(result.stderr).toBe(
		`The first claude on PATH is ${harness.realClaude}, not the shim. Add this to your shell rc, after anything else that changes PATH:\n  export PATH="$HOME/.local/share/ccp/bin:$PATH"\n`,
	);
});

test("run from a mise install, install-shim points through the tool's latest link so upgrades keep working", async () => {
	await using harness = await createHarness();
	const tool = join(
		harness.dir,
		"mise/installs/github-gsong-claude-profile-manager",
	);
	const self = await harness.addProgram(
		"mise/installs/github-gsong-claude-profile-manager/0.1.0",
		"ccp",
	);
	await symlink("./0.1.0", join(tool, "latest"));

	await harness.run(["install-shim"], { self });

	expect(
		await readlink(join(harness.home, ".local/share/ccp/bin/claude")),
	).toBe(join(tool, "latest/ccp"));
});

test("install-shim run again replaces its old symlink", async () => {
	await using harness = await createHarness();
	const shim = join(harness.home, ".local/share/ccp/bin/claude");
	await harness.run(["install-shim"], { self: "/old/ccp" });

	const result = await harness.run(["install-shim"]);

	expect(result.exitCode).toBe(0);
	expect(await readlink(shim)).toBe(harness.self);
});

test("install-shim refuses to replace a claude in the shim dir that isn't a symlink", async () => {
	await using harness = await createHarness();
	const shim = await harness.addProgram("my-bin", "claude");

	const result = await harness.run(["install-shim", "--dir", join(shim, "..")]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: ${shim} exists and isn't a symlink; move it aside first\n`,
	);
	expect(await Bun.file(shim).text()).toBe("#!/bin/sh\n");
});

test("install-shim --dir puts the shim there, and says nothing more once it's first on PATH", async () => {
	await using harness = await createHarness();
	const dir = join(harness.dir, "my-bin");

	const result = await harness.run(["install-shim", "--dir", dir], {
		env: { PATH: `${dir}:${harness.realBin}` },
	});

	expect(await readlink(join(dir, "claude"))).toBe(harness.self);
	expect(result).toMatchObject({
		exitCode: 0,
		stdout: `${join(dir, "claude")}\n`,
		stderr: "",
	});
});

test.each([[["--dir"]], [["--bogus"]], [["--dir", "a", "b"]]])(
	"install-shim with arguments %j is a usage error",
	async (args) => {
		await using harness = await createHarness();

		expect(await harness.run(["install-shim", ...args])).toMatchObject({
			exitCode: 2,
			stderr:
				"ccp: usage: ccp install-shim [--dir <dir>]\nRun 'ccp --help' for usage.\n",
		});
	},
);

test("install-shim refuses to replace a claude symlink that leads somewhere other than ccp", async () => {
	await using harness = await createHarness();
	await mkdir(join(harness.dir, "native-bin"));
	const native = join(harness.dir, "native-bin/claude");
	await symlink(harness.realClaude, native);

	const result = await harness.run([
		"install-shim",
		"--dir",
		join(harness.dir, "native-bin"),
	]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: ${native} links to ${harness.realClaude}, not ccp; move it aside first\n`,
	);
	expect(await readlink(native)).toBe(harness.realClaude);
});
