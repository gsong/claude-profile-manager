/** Where ccp writes text. */
export interface Output {
	write(text: string): void;
}

/** Everything ccp reads from or writes to the world outside its code. */
export interface Context {
	env: Record<string, string | undefined>;
	/** The name ccp was started as. `claude` means it runs as the shim. */
	invokedAs: string;
	cwd: string;
	/** The path of the running ccp binary. */
	self: string;
	stdout: Output;
	stderr: Output;
	/**
	 * This Mac's name, which `[machines.<name>]` in config.toml matches. ccp
	 * calls it only when the config has a `[machines]` table.
	 */
	machineName(): string;
	/**
	 * Replaces ccp with the program at `path`. It returns only when the
	 * program can't start, or in tests, and gives the exit code to use.
	 */
	exec(path: string, args: string[], env: Record<string, string>): number;
}
