import packageJson from "../package.json" with { type: "json" };
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";

/** Runs one ccp command and returns its exit code. */
export async function main(args: string[], ctx: Context): Promise<number> {
	try {
		return await dispatch(args, ctx);
	} catch (error) {
		if (error instanceof UsageError) {
			ctx.stderr.write(`ccp: ${error.message}\nRun 'ccp --help' for usage.\n`);
			return 2;
		}
		if (error instanceof CcpError) {
			ctx.stderr.write(`ccp: ${error.message}\n`);
			return 1;
		}
		throw error;
	}
}

async function dispatch(args: string[], ctx: Context): Promise<number> {
	const [command] = args;
	if (command === undefined) {
		ctx.stderr.write(helpText());
		return 2;
	}
	if (command === "--version") {
		ctx.stdout.write(`${packageJson.version}\n`);
		return 0;
	}
	if (command === "--help" || command === "-h") {
		ctx.stdout.write(helpText());
		return 0;
	}
	throw new UsageError(`unknown command '${command}'`);
}

function helpText(): string {
	return `ccp runs Claude Code under one profile per claude.ai account.

Usage:
  ccp <profile> [command...]

Options:
  -h, --help  Show this help
  --version   Print the version
`;
}
