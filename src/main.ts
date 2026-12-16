import packageJson from "../package.json" with { type: "json" };
import { bind } from "./bind.ts";
import type { Context } from "./context.ts";
import { CcpError, UsageError } from "./errors.ts";
import { installShim } from "./install-shim.ts";
import { launchProfile, runShim } from "./launch.ts";
import { migrate } from "./migrate.ts";
import { moveRecords } from "./move-records.ts";
import { newProfile } from "./new.ts";
import { printProfile } from "./profile.ts";

/** Runs one ccp command and returns its exit code. */
export async function main(args: string[], ctx: Context): Promise<number> {
	try {
		if (ctx.invokedAs === "claude") return await runShim(args, ctx);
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
	const [command, ...rest] = args;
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
	if (command === "bind") {
		return bind(rest, ctx);
	}
	if (command === "install-shim") {
		return installShim(rest, ctx);
	}
	if (command === "migrate") {
		return migrate(rest, ctx);
	}
	if (command === "move-records") {
		return moveRecords(rest, ctx);
	}
	if (command === "new") {
		return newProfile(rest, ctx);
	}
	if (command === "profile") {
		return printProfile(rest, ctx);
	}
	if (command.startsWith("-")) {
		throw new UsageError(`unknown command '${command}'`);
	}
	return launchProfile(command, rest, ctx);
}

function helpText(): string {
	return `ccp runs Claude Code under one profile per claude.ai account.

Usage:
  ccp <profile> [command...]     Run a command, claude by default, under a profile
  ccp new <profile>              Make a profile's directory and link the shared config
  ccp bind <profile> [dir]       Bind a directory, the current one by default, to a profile
  ccp profile [dir]              Print the profile claude starts under in a directory,
                                 the current one by default
  ccp migrate [--from <dir>] [--apply]
                                 Copy history from ~/.claude, or <dir>, into the
                                 profiles by binding; without --apply, only show the plan
  ccp move-records <dir> --to <profile> [--path <new dir>] [--apply [--include-name-matches]]
                                 Move the records of a dir, and of the dirs below it,
                                 into a profile, renamed to <new dir> when given;
                                 without --apply, only show the plan
  ccp install-shim [--dir <dir>] Put the claude shim in a dir, ~/.local/share/ccp/bin by default

Started as claude (through the shim), ccp picks the profile itself and runs
the real claude.

Options:
  -h, --help  Show this help
  --version   Print the version
`;
}
