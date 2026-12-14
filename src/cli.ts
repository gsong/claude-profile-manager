import { basename } from "node:path";
import { execve } from "./exec.ts";
import { localMachineName } from "./machine.ts";
import { main } from "./main.ts";

process.exitCode = await main(process.argv.slice(2), {
	env: process.env,
	invokedAs: basename(process.argv0),
	cwd: process.cwd(),
	self: process.execPath,
	machineName: localMachineName,
	stdout: process.stdout,
	stderr: process.stderr,
	exec: execve,
});
