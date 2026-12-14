import { expect, test } from "bun:test";
import { mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { createHarness, twoProfiles } from "./harness.ts";

test("ccp <profile> hands over to the real claude under that profile, with its overlay", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const overlay = await harness.writeOverlay("work", { model: "opus" });

	const result = await harness.run(["work"]);

	expect(result.exitCode).toBe(0);
	expect(result.exec?.path).toBe(harness.realClaude);
	expect(result.exec?.args).toEqual(["--settings", overlay]);
	expect(result.exec?.env).toMatchObject({
		CLAUDE_CONFIG_DIR: join(harness.home, ".claude-profiles", "work"),
		CCP_PROFILE: "work",
		CCP_EXPECTED_ORG: "org-work",
		CCP_LABEL: "Work",
		CCP_COLOR: "blue",
	});
});

test("ccp <profile> removes the env vars that override a saved login", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const overrides = [
		"ANTHROPIC_API_KEY",
		"ANTHROPIC_AUTH_TOKEN",
		"CLAUDE_CODE_OAUTH_TOKEN",
		"CLAUDE_CODE_USE_BEDROCK",
		"CLAUDE_CODE_USE_VERTEX",
		"CLAUDE_CODE_USE_FOUNDRY",
		"ANTHROPIC_PROFILE",
		"ANTHROPIC_FEDERATION_RULE_ID",
		"ANTHROPIC_ORGANIZATION_ID",
	];

	const result = await harness.run(["work"], {
		env: {
			...Object.fromEntries(overrides.map((name) => [name, "x"])),
			KEEP_ME: "1",
		},
	});

	expect(Object.keys(result.exec?.env ?? {})).not.toContainAnyValues(overrides);
	expect(result.exec?.env.KEEP_ME).toBe("1");
});

test("started as claude, ccp picks the bound profile and skips its own symlink on PATH", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[bindings]\n"src/client-a" = "client-a"\n`,
	);
	const shim = await harness.addShim("shim-bin");
	const shimBin = join(shim, "..");

	const result = await harness.run(["-p", "hello world"], {
		invokedAs: "claude",
		cwd: join(harness.home, "src/client-a/app"),
		env: { PATH: `${shimBin}:${harness.realBin}` },
	});

	expect(result.exitCode).toBe(0);
	expect(result.exec?.path).toBe(harness.realClaude);
	expect(result.exec?.args).toEqual(["-p", "hello world"]);
	expect(result.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("ccp <profile> <command...> runs that command under the profile, without --settings", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await harness.writeOverlay("client-a", { model: "opus" });
	const ccmcp = await harness.addProgram("real-bin", "ccmcp");

	const result = await harness.run(["client-a", "ccmcp", "--pick"]);

	expect(result.exec?.path).toBe(ccmcp);
	expect(result.exec?.args).toEqual(["--pick"]);
	expect(result.exec?.env).toMatchObject({
		CLAUDE_CONFIG_DIR: join(harness.home, ".claude-profiles", "client-a"),
		CCP_PROFILE: "client-a",
	});
});

test("started as claude with a CLAUDE_CONFIG_DIR outside the profiles, ccp passes the start through untouched", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await harness.writeOverlay("work", { model: "opus" });
	const env = {
		CLAUDE_CONFIG_DIR: "/tmp/scratch-claude",
		ANTHROPIC_API_KEY: "k",
	};

	const result = await harness.run(["--version"], { invokedAs: "claude", env });

	expect(result.exec?.path).toBe(harness.realClaude);
	expect(result.exec?.args).toEqual(["--version"]);
	expect(result.exec?.env).toEqual({
		HOME: harness.home,
		PATH: harness.realBin,
		TMPDIR: harness.tmp,
		...env,
	});
});

test("started as claude with only the shim on PATH, ccp says the real claude is missing", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const shim = await harness.addShim("shim-bin");

	const result = await harness.run([], {
		invokedAs: "claude",
		env: { PATH: join(shim, "..") },
	});

	expect(result).toEqual({
		exitCode: 1,
		stdout: "",
		stderr: "ccp: claude is not on PATH\n",
		exec: undefined,
	});
});

test("ccp <profile> without a profile config names the file it looked for", async () => {
	await using harness = await createHarness();

	const result = await harness.run(["work"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		`ccp: no profile config at ${join(harness.home, ".config/claude-profiles/config.toml")}\n`,
	);
	expect(result.exec).toBeUndefined();
});

test("ccp <profile> with a name the config doesn't list is an error", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	const result = await harness.run(["nope"]);

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe("ccp: no profile 'nope' in config.toml\n");
	expect(result.exec).toBeUndefined();
});

test("a binding matches when the current directory is HOME's resolved path, as process.cwd() gives it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[bindings]\n"src/client-a" = "client-a"\n`,
	);
	const project = join(harness.home, "src/client-a");
	await mkdir(project, { recursive: true });
	const linkedHome = join(harness.home, "..", "linked-home");
	await symlink(harness.home, linkedHome);

	const result = await harness.run([], {
		invokedAs: "claude",
		cwd: await realpath(project),
		env: { HOME: linkedHome },
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("a CLAUDE_CONFIG_DIR spelled with a trailing slash still names its profile", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	const result = await harness.run([], {
		invokedAs: "claude",
		env: {
			CLAUDE_CONFIG_DIR: `${join(harness.home, ".claude-profiles/client-a")}/`,
			ANTHROPIC_API_KEY: "k",
		},
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("client-a");
	expect(result.exec?.env.ANTHROPIC_API_KEY).toBeUndefined();
});

test("a binding written with a trailing slash matches", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[bindings]\n"src/client-a/" = "client-a"\n`,
	);

	const result = await harness.run([], {
		invokedAs: "claude",
		cwd: join(harness.home, "src/client-a"),
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("bindings match when HOME ends with a slash", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[bindings]\n"src/client-a" = "client-a"\n`,
	);
	await mkdir(join(harness.home, "src/client-a"), { recursive: true });

	const result = await harness.run([], {
		invokedAs: "claude",
		cwd: await realpath(join(harness.home, "src/client-a")),
		env: { HOME: `${harness.home}/` },
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("a config.toml that doesn't parse is a one-line error naming the file", async () => {
	await using harness = await createHarness();
	await harness.writeConfig('default = "work\n');

	const result = await harness.run([], { invokedAs: "claude" });

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toStartWith(
		`ccp: can't parse ${join(harness.home, ".config/claude-profiles/config.toml")}: `,
	);
	expect(result.stderr.trimEnd().split("\n")).toHaveLength(1);
});

test("the shim skips a claude shim that leads to another ccp copy, so two installs can't exec each other", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const otherCcp = await harness.addProgram("other-install", "ccp");
	await mkdir(join(harness.dir, "other-shim"));
	await symlink(otherCcp, join(harness.dir, "other-shim/claude"));
	const ownShim = await harness.addShim("own-shim");

	const result = await harness.run([], {
		invokedAs: "claude",
		env: {
			PATH: `${join(ownShim, "..")}:${join(harness.dir, "other-shim")}:${harness.realBin}`,
		},
	});

	expect(result.exec?.path).toBe(harness.realClaude);
});

test("a profile name that is an Object property, such as constructor, isn't a listed profile", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	const result = await harness.run(["constructor"]);

	expect(result).toMatchObject({
		exitCode: 1,
		stderr: "ccp: no profile 'constructor' in config.toml\n",
	});
});

/** twoProfiles, with `mac-b` defaulting to client-a and `src/work` bound to work. */
const perMac = `${twoProfiles}
[machines.mac-b]
default = "client-a"

[bindings]
"src/work" = "work"
`;

test("started as claude outside any binding, ccp picks this Mac's default", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(perMac);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
	});

	expect(result.exitCode).toBe(0);
	expect(result.exec?.env.CCP_PROFILE).toBe("client-a");
});

test("started as claude in a bound dir, the binding beats this Mac's default", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(perMac);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
		cwd: join(harness.home, "src/work/app"),
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("work");
});

test("started as claude with CLAUDE_CONFIG_DIR set to a profile, it beats this Mac's default", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(perMac);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
		env: {
			CLAUDE_CONFIG_DIR: join(harness.home, ".claude-profiles", "work"),
		},
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("work");
});

test("started as claude on a Mac with no [machines] entry, ccp picks the top-level default", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(perMac);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-c",
	});

	expect(result.exec?.env.CCP_PROFILE).toBe("work");
});

test("a Mac's default that names no listed profile is an error naming it and the Mac", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(
		`${twoProfiles}\n[machines.mac-b]\ndefault = "missing"\n`,
	);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
	});

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		"ccp: the default profile 'missing' for this Mac, [machines.mac-b], is not in config.toml\n",
	);
	expect(result.exec).toBeUndefined();
});

test("a Mac's default that isn't a string is an error naming the Mac", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}\n[machines.mac-b]\ndefault = 1\n`);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
	});

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		"ccp: [machines.mac-b] default must be a profile name\n",
	);
});

test("a [machines] entry for this Mac that isn't a table is an error naming the Mac", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`${twoProfiles}\n[machines]\nmac-b = "client-a"\n`);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
	});

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe(
		"ccp: [machines.mac-b] must be a table with a default profile name\n",
	);
	expect(result.exec).toBeUndefined();
});

test("a top-level machines that isn't a table is an error", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(`machines = "mac-b"\n${twoProfiles}`);

	const result = await harness.run([], {
		invokedAs: "claude",
		machine: "mac-b",
	});

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toBe("ccp: [machines] must be a table\n");
	expect(result.exec).toBeUndefined();
});
