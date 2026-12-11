import { basename } from "node:path";
import type { Context } from "./context.ts";
import { CcpError } from "./errors.ts";
import { spelledUnderHome } from "./launch.ts";
import { isAtOrBelow } from "./records.ts";

/** A running claude and the directory it runs in. */
export interface Session {
	pid: number;
	cwd: string;
}

/**
 * The first claude session that runs in one of `dirs` or below it. lsof gives
 * each process's working directory, and ps tells which processes are claude.
 * lsof names a claude process after its version file, so it can't tell.
 */
export async function sessionIn(
	dirs: string[],
	home: string,
	ctx: Context,
): Promise<Session | undefined> {
	const inside: Session[] = [];
	for (const each of workingDirs(run("lsof", ["-d", "cwd", "-Fpn"], ctx))) {
		const cwd = await spelledUnderHome(each.cwd, home);
		if (dirs.some((dir) => isAtOrBelow(cwd, dir))) {
			inside.push({ pid: each.pid, cwd });
		}
	}
	if (inside.length === 0) return undefined;
	const pids = inside.map((each) => each.pid).join(",");
	const claudes = claudePids(run("ps", ["-o", "pid=,args=", "-p", pids], ctx));
	return inside.find((each) => claudes.has(each.pid));
}

/** Runs `name` from ccp's PATH and gives its stdout. Its exit code is ignored. */
function run(name: string, args: string[], ctx: Context): string {
	const path = Bun.which(name, { PATH: ctx.env.PATH ?? "" });
	if (path === null) {
		throw new CcpError(
			`can't check for running claude sessions: ${name} is not on PATH`,
		);
	}
	return Bun.spawnSync([path, ...args], { stderr: "ignore" }).stdout.toString();
}

/** The pid and working directory of each process in lsof's `-Fpn` output. */
function workingDirs(output: string): Session[] {
	const found: Session[] = [];
	let pid: number | undefined;
	for (const line of output.split("\n")) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		else if (line.startsWith("n") && pid !== undefined) {
			found.push({ pid, cwd: line.slice(1) });
		}
	}
	return found;
}

/** The pids in ps's `pid=,args=` output whose program is claude. */
function claudePids(output: string): Set<number> {
	const pids = new Set<number>();
	for (const line of output.split("\n")) {
		const [pid, program] = line.trim().split(/\s+/);
		if (program !== undefined && basename(program) === "claude") {
			pids.add(Number(pid));
		}
	}
	return pids;
}
