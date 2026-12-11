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
	 * Replaces ccp with the program at `path`. It returns only when the
	 * program can't start, or in tests, and gives the exit code to use.
	 */
	exec(path: string, args: string[], env: Record<string, string>): number;
}
