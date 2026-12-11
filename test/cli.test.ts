import { expect, test } from "bun:test";
import packageJson from "../package.json" with { type: "json" };
import { createHarness } from "./harness.ts";

test("--version prints the version from package.json", async () => {
	await using harness = await createHarness();

	expect(await harness.run(["--version"])).toEqual({
		exitCode: 0,
		stdout: `${packageJson.version}\n`,
		stderr: "",
	});
});

test.each([["--help"], ["-h"]])("%s prints usage on stdout", async (flag) => {
	await using harness = await createHarness();

	const result = await harness.run([flag]);

	expect(result.exitCode).toBe(0);
	expect(result.stderr).toBe("");
	expect(result.stdout).toMatch(/^ {2}ccp <profile>/m);
	expect(result.stdout).toMatch(/^ {2}ccp new <profile>/m);
	expect(result.stdout).toMatch(/^ {2}ccp bind <profile> \[dir\]/m);
	expect(result.stdout).toMatch(/^ {2}ccp install-shim \[--dir <dir>\]/m);
	expect(result.stdout).toMatch(
		/^ {2}ccp move-records <dir> --to <profile> \[--path <new dir>\]/m,
	);
});

test("an unknown flag is a usage error on stderr", async () => {
	await using harness = await createHarness();

	expect(await harness.run(["--bogus"])).toEqual({
		exitCode: 2,
		stdout: "",
		stderr: "ccp: unknown command '--bogus'\nRun 'ccp --help' for usage.\n",
	});
});

test("no command is a usage error that shows the help on stderr", async () => {
	await using harness = await createHarness();

	const result = await harness.run([]);

	expect(result.exitCode).toBe(2);
	expect(result.stdout).toBe("");
	expect(result.stderr).toMatch(/^ {2}ccp <profile>/m);
});
