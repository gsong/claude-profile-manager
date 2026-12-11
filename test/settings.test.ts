import { expect, test } from "bun:test";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHarness, type ExecCall, twoProfiles } from "./harness.ts";

const overlay = {
	model: "opus",
	enabledPlugins: { "client@client-market": true, "shared@market": false },
	extraKnownMarketplaces: { "client-market": { source: "github" } },
};

/** The one --settings file in an exec, parsed, plus the args around it. */
async function settingsOf(exec?: ExecCall) {
	const args = exec?.args ?? [];
	const at = args.indexOf("--settings");
	expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
	const path = args[at + 1] ?? "";
	return {
		path,
		settings: await Bun.file(path).json(),
		otherArgs: args.filter((_, index) => index !== at && index !== at + 1),
	};
}

test("a caller's --settings file merges over the overlay into one --settings, caller winning", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await harness.writeOverlay("work", overlay);
	const caller = join(harness.tmp, "caller.json");
	await writeFile(
		caller,
		JSON.stringify({
			model: "sonnet",
			enabledPlugins: { "shared@market": true, "extra@market": true },
		}),
	);

	const result = await harness.run(
		["-p", "hi", "--settings", caller, "--verbose"],
		{
			invokedAs: "claude",
		},
	);
	const { path, settings, otherArgs } = await settingsOf(result.exec);

	// The profile's own dir, not a shared temp dir another user could plant in.
	expect(
		path.startsWith(join(harness.home, ".claude-profiles/work/ccp-settings/")),
	).toBe(true);
	expect((await stat(path)).mode & 0o777).toBe(0o600);
	expect(otherArgs).toEqual(["-p", "hi", "--verbose"]);
	expect(settings).toEqual({
		model: "sonnet",
		enabledPlugins: {
			"client@client-market": true,
			"shared@market": true,
			"extra@market": true,
		},
		extraKnownMarketplaces: { "client-market": { source: "github" } },
	});
});

test.each([
	["inline JSON", ["--settings", '{"model":"haiku"}']],
	["the --settings= form", ['--settings={"model":"haiku"}']],
])(
	"a caller's --settings as %s merges over the overlay",
	async (_, callerArgs) => {
		await using harness = await createHarness();
		await harness.writeConfig(twoProfiles);
		await harness.writeOverlay("work", overlay);

		const result = await harness.run(callerArgs, { invokedAs: "claude" });
		const { settings, otherArgs } = await settingsOf(result.exec);

		expect(otherArgs).toEqual([]);
		expect(settings).toEqual({ ...overlay, model: "haiku" });
	},
);

test.each([
	["a missing file", "/nonexistent/settings.json"],
	["broken JSON", "{model:"],
])(
	"a caller's --settings with %s is an error naming the value",
	async (_, value) => {
		await using harness = await createHarness();
		await harness.writeConfig(twoProfiles);
		await harness.writeOverlay("work", overlay);

		const result = await harness.run(["--settings", value], {
			invokedAs: "claude",
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toStartWith(`ccp: can't read --settings ${value}: `);
		expect(result.exec).toBeUndefined();
	},
);

test("without an overlay, a caller's --settings passes through as given", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);

	const result = await harness.run(
		["--settings", '{"model":"haiku"}', "-p", "hi"],
		{
			invokedAs: "claude",
		},
	);

	expect(result.exec?.args).toEqual([
		"--settings",
		'{"model":"haiku"}',
		"-p",
		"hi",
	]);
});

test("the same merged settings reuse one file, so repeat starts leave no pile of temp files", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	await harness.writeOverlay("work", overlay);
	const start = () =>
		harness.run(["--settings", '{"model":"haiku"}'], { invokedAs: "claude" });

	const first = await settingsOf((await start()).exec);
	const second = await settingsOf((await start()).exec);

	expect(second.path).toBe(first.path);
});

test("a broken overlay is an error naming its file when a merge needs it", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const path = await harness.writeOverlay("work", {});
	await writeFile(path, "{oops");

	const result = await harness.run(["--settings", "{}"], {
		invokedAs: "claude",
	});

	expect(result.exitCode).toBe(1);
	expect(result.stderr).toStartWith(`ccp: can't read overlay ${path}: `);
});

test("a --settings after -- is left for claude, not merged", async () => {
	await using harness = await createHarness();
	await harness.writeConfig(twoProfiles);
	const path = await harness.writeOverlay("work", overlay);

	const result = await harness.run(["-p", "--", "--settings", "foo"], {
		invokedAs: "claude",
	});

	expect(result.exec?.args).toEqual([
		"--settings",
		path,
		"-p",
		"--",
		"--settings",
		"foo",
	]);
});
