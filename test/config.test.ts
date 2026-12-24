import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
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

const writeConfig = (config: object) => writeFile(path, JSON.stringify(config));

test("createConfig reads telegram.json from pi's agent directory and persists updates", async () => {
	await writeConfig({ botToken: "token", allowedUserId: 42 });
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

test("downloadDir defaults to the system temp directory and is normalized, expanding ~", async () => {
	await writeConfig({ botToken: "token" });
	assert.equal((await createConfig()).downloadDir, tmpdir());

	await writeConfig({ botToken: "token", downloadDir: "~/Telegram/" });
	assert.equal((await createConfig()).downloadDir, join(homedir(), "Telegram"));
});

test("downloadDir must not be relative", async () => {
	await writeConfig({ botToken: "token", downloadDir: "Telegram" });
	await assert.rejects(createConfig(), {
		message: `Telegram bridge: "downloadDir" in ${path} must be an absolute path or start with ~/.`,
	});
});
