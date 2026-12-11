import { main } from "../src/main.ts";

export interface RunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

/** Runs ccp's command entry point with these arguments and env. */
export async function run(
	args: string[],
	env: Record<string, string | undefined> = {},
): Promise<RunResult> {
	let stdout = "";
	let stderr = "";
	const exitCode = await main(args, {
		env,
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
	});
	return { exitCode, stdout, stderr };
}
