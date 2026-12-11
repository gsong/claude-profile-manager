import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	chmod,
	mkdir,
	mkdtemp,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

let dir: string;
let binary: string;

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "ccp-build-"));
	binary = join(dir, "ccp");
	const build = Bun.spawnSync(
		[process.execPath, "build", "--compile", "src/cli.ts", "--outfile", binary],
		{
			cwd: join(import.meta.dir, ".."),
			stderr: "pipe",
		},
	);
	if (build.exitCode !== 0) throw new Error(build.stderr.toString());
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

function runBinary(args: string[]) {
	const result = Bun.spawnSync([binary, ...args], {
		cwd: dir,
		env: { PATH: "/usr/bin:/bin" },
	});
	return {
		exitCode: result.exitCode,
		stdout: result.stdout.toString(),
		stderr: result.stderr.toString(),
	};
}

test("the compiled binary prints the version it was built with", () => {
	expect(runBinary(["--version"])).toEqual({
		exitCode: 0,
		stdout: `${packageJson.version}\n`,
		stderr: "",
	});
});

test("the compiled binary exits 2 on an unknown flag", () => {
	const result = runBinary(["--bogus"]);

	expect(result.exitCode).toBe(2);
	expect(result.stderr).toContain("unknown command '--bogus'");
});

test("the compiled binary, started as claude, execs the real claude under the bound profile", async () => {
	const home = join(dir, "home");
	const configDir = join(home, ".config/claude-profiles");
	const shimBin = join(dir, "shim-bin");
	const realBin = join(dir, "real-bin");
	const project = join(home, "src/client-a");
	await Promise.all(
		[join(configDir, "overlays"), shimBin, realBin, project].map((path) =>
			mkdir(path, { recursive: true }),
		),
	);
	await writeFile(
		join(configDir, "config.toml"),
		`default = "work"
[profiles.work]
org = "org-work"
label = "Work"
[profiles.client-a]
org = "org-a"
label = "Client A"
[bindings]
"src/client-a" = "client-a"
`,
	);
	const overlay = join(configDir, "overlays/client-a.json");
	await writeFile(overlay, "{}");
	await writeFile(
		join(realBin, "claude"),
		`#!/bin/sh\nprintf '%s\\n' "$$" "$@" "$CLAUDE_CONFIG_DIR" "\${ANTHROPIC_API_KEY-unset}"\n`,
	);
	await chmod(join(realBin, "claude"), 0o755);
	await symlink(binary, join(shimBin, "claude"));

	const result = Bun.spawnSync(["claude", "-p", "hello world"], {
		cwd: project,
		env: {
			HOME: home,
			PATH: `${shimBin}:${realBin}:/usr/bin:/bin`,
			ANTHROPIC_API_KEY: "key",
		},
	});
	const [pid, ...lines] = result.stdout.toString().trimEnd().split("\n");

	expect(result.exitCode).toBe(0);
	// execve keeps ccp's process id, so no ccp parent is left running.
	expect(Number(pid)).toBe(result.pid);
	expect(lines).toEqual([
		"--settings",
		overlay,
		"-p",
		"hello world",
		join(home, ".claude-profiles/client-a"),
		"unset",
	]);
});
