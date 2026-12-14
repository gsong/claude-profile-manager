import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/main.ts";

/** The program ccp handed itself over to, with what it passed. */
export interface ExecCall {
	path: string;
	args: string[];
	env: Record<string, string>;
}

export interface RunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	/** The exec ccp made, or undefined when it made none. */
	exec?: ExecCall;
}

export interface RunOptions {
	/** The name ccp was started as. `claude` makes it act as the shim. */
	invokedAs?: string;
	cwd?: string;
	/** The path of the running ccp binary, in place of the harness's `self`. */
	self?: string;
	/** This Mac's name, as ccp sees it. `test-mac` by default. */
	machine?: string;
	/** Env vars over the defaults (HOME, PATH, TMPDIR). `undefined` unsets one. */
	env?: Record<string, string | undefined>;
}

export interface Harness extends AsyncDisposable {
	/** The temporary home, passed to ccp as HOME. */
	home: string;
	/** The temporary directory, passed to ccp as TMPDIR. */
	tmp: string;
	/** The path of the running ccp binary, as ccp sees it. It exists. */
	self: string;
	/** A directory on the default PATH that holds the real `claude`. */
	realBin: string;
	/** The real `claude` in `realBin`. */
	realClaude: string;
	/** Writes `config.toml` in the profile config. */
	writeConfig(toml: string): Promise<void>;
	/** Reads `config.toml` from the profile config. */
	readConfig(): Promise<string>;
	/** Writes a profile's overlay and gives its path. */
	writeOverlay(profile: string, settings: object): Promise<string>;
	/**
	 * Makes an executable `name` in a new or existing directory `bin` under
	 * the harness. `script` is its shell body, which does nothing by default.
	 */
	addProgram(bin: string, name: string, script?: string): Promise<string>;
	/** The harness's temporary directory, which holds everything else. */
	dir: string;
	/** Makes `bin/claude` a symlink to ccp, as `ccp install-shim` would. */
	addShim(bin: string): Promise<string>;
	/** Runs ccp's command entry point with these arguments. */
	run(args: string[], options?: RunOptions): Promise<RunResult>;
}

/** Profile config with two profiles, `work` as the default and no bindings. */
export const twoProfiles = `
default = "work"

[profiles.work]
org = "org-work"
label = "Work"
color = "blue"

[profiles.client-a]
org = "org-a"
label = "Client A"
`;

/**
 * Makes a temporary home, a ccp binary path, and a real `claude` on PATH, so a
 * test never touches the real profile config or a real Claude sign-in.
 */
export async function createHarness(): Promise<Harness> {
	const dir = await mkdtemp(join(tmpdir(), "ccp-test-"));
	const home = join(dir, "home");
	const configDir = join(home, ".config", "claude-profiles");
	const tmp = join(dir, "tmp");
	await mkdir(join(configDir, "overlays"), { recursive: true });
	await mkdir(tmp);

	const addProgram = async (bin: string, name: string, script = "") => {
		await mkdir(join(dir, bin), { recursive: true });
		const path = join(dir, bin, name);
		await writeFile(path, `#!/bin/sh\n${script}`);
		await chmod(path, 0o755);
		return path;
	};
	const self = await addProgram("ccp-install", "ccp");
	const realClaude = await addProgram("real-bin", "claude");
	const realBin = join(dir, "real-bin");

	return {
		dir,
		home,
		tmp,
		self,
		realBin,
		realClaude,
		addProgram,
		async writeConfig(toml) {
			await writeFile(join(configDir, "config.toml"), toml);
		},
		async readConfig() {
			return readFile(join(configDir, "config.toml"), "utf8");
		},
		async writeOverlay(profile, settings) {
			const path = join(configDir, "overlays", `${profile}.json`);
			await writeFile(path, JSON.stringify(settings));
			return path;
		},
		async addShim(bin) {
			await mkdir(join(dir, bin), { recursive: true });
			const path = join(dir, bin, "claude");
			await symlink(self, path);
			return path;
		},
		async run(args, options = {}) {
			let stdout = "";
			let stderr = "";
			let exec: ExecCall | undefined;
			const env = withoutUnset({
				HOME: home,
				PATH: realBin,
				TMPDIR: tmp,
				...options.env,
			});
			const exitCode = await main(args, {
				env,
				invokedAs: options.invokedAs ?? "ccp",
				cwd: options.cwd ?? home,
				self: options.self ?? self,
				machineName: () => options.machine ?? "test-mac",
				stdout: {
					write: (text) => {
						stdout += text;
					},
				},
				stderr: {
					write: (text) => {
						stderr += text;
					},
				},
				exec(path, execArgs, execEnv) {
					exec = { path, args: execArgs, env: execEnv };
					return 0;
				},
			});
			return { exitCode, stdout, stderr, exec };
		},
		async [Symbol.asyncDispose]() {
			await rm(dir, { recursive: true, force: true });
		},
	};
}

function withoutUnset(
	env: Record<string, string | undefined>,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(env).filter(
			(entry): entry is [string, string] => entry[1] !== undefined,
		),
	);
}
