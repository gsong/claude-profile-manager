/** Where ccp writes text. */
export interface Output {
	write(text: string): void;
}

/** Everything ccp reads from or writes to the world outside its code. */
export interface Context {
	env: Record<string, string | undefined>;
	stdout: Output;
	stderr: Output;
}
