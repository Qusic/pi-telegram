import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createConfig } from "../src/config.ts";

let agentDir: string;
let path: string;

beforeEach(async () => {
	agentDir = await mkdtemp(join(tmpdir(), "pi-telegram-config-test-"));
	// No restore needed: node --test runs each test file in its own process.
	process.env.PI_CODING_AGENT_DIR = agentDir;
	path = join(agentDir, "telegram.json");
});

afterEach(async () => {
	await rm(agentDir, { recursive: true });
});

test("createConfig reads telegram.json from pi's agent directory and persists updates", async () => {
	await writeFile(path, `${JSON.stringify({ botToken: "token", allowedUserId: 42 })}\n`);
	const config = await createConfig();
	assert.equal(config.path, path);
	assert.deepEqual(config.get(), { botToken: "token", allowedUserId: 42 });

	await config.update({ lastUpdateId: 7 });
	assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { botToken: "token", allowedUserId: 42, lastUpdateId: 7 });
});

test("createConfig asks for a bot token when telegram.json is missing", async () => {
	await assert.rejects(createConfig(), {
		message: new RegExp(`^Telegram bridge: ${RegExp.escape(path)} missing "botToken"\\.`),
	});
});

test("createConfig reports malformed telegram.json instead of a missing token", async () => {
	await writeFile(path, '{ "botToken": "token", }\n');
	await assert.rejects(createConfig(), {
		message: new RegExp(`^Telegram bridge: ${RegExp.escape(path)} is not valid JSON\\. `),
	});
});
