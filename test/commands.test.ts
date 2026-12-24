import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createPiProcessHarness, type PiProcessHarness } from "./support/pi-process.ts";

test("missing authorization warns in pi for an update queued before startup", async (t) => {
	const userId = 314_159;
	const harness = await createPiProcessHarness({
		responses: [],
		telegramConfig: {},
		preloadedTelegramMessages: [{ text: "bootstrap authorization", userId }],
	});
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	const warning = await harness.waitForNotification((notification) => notification.message.includes(String(userId)));
	assert.equal(warning.notifyType, "warning");
	assert.equal(
		warning.message,
		`Telegram user id ${userId} needs authorization. ` +
			`Add "allowedUserId": ${userId} to ${join(harness.agentDir, "telegram.json")}, then restart pi.`,
	);
	assert.equal(harness.telegram.getSentTextCount(), 0);
	assert.deepEqual(await harness.getFauxCalls(), []);
});

test("startup cursor still skips queued turns after authorization", async (t) => {
	const harness = await createPiProcessHarness({
		responses: [{ content: "fresh reply" }],
		telegramConfig: { allowedUserId: 42 },
		preloadedTelegramMessages: [{ text: "stale queued request" }],
	});
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	assert.deepEqual(await harness.getFauxCalls(), []);
	harness.telegram.receiveText("fresh request");
	await harness.telegram.waitForText((message) => message.kind === "message" && message.markdown === "fresh reply");
	await harness.waitForIdle();
	assert.equal((await harness.getFauxCalls()).length, 1);
});

test("unauthorized Telegram users are silently ignored", async (t) => {
	const harness = await createPiProcessHarness({ responses: [] });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	const updateId = harness.telegram.receiveText("intruder request", { userId: 999 });
	await harness.telegram.waitForUpdateConsumed(updateId);
	assert.equal(harness.telegram.getSentTextCount(), 0);
	assert.deepEqual(await harness.getFauxCalls(), []);
});

test("a message with nothing to forward never reaches the model", async (t) => {
	const harness = await createPiProcessHarness({ responses: [{ content: "reply" }] });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	// No text, caption or file, like a location or contact.
	harness.telegram.receiveText("");
	harness.telegram.receiveText("real request");
	await harness.telegram.waitForText((message) => message.kind === "message" && message.markdown === "reply");
	await harness.waitForIdle();

	const calls = await harness.getFauxCalls();
	assert.equal(calls.length, 1);
	assert.deepEqual(
		calls[0]?.messages.filter((message) => message.role === "user").map((message) => message.content),
		[[{ type: "text", text: "real request" }]],
	);
});

test("pi extension commands are refused instead of run from Telegram", async (t) => {
	const harness = await createPiProcessHarness({ responses: [{ content: "private TUI reply" }] });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});
	const refusal = "`/telegram-execute-action` is a pi command; run it in pi itself.";

	// The bridge's own internal command is the extension command available here.
	harness.telegram.receiveText("/telegram-execute-action");
	await harness.telegram.waitForText((message) => message.kind === "message" && message.markdown === refusal);

	// Nothing is left waiting for a run: the next TUI run stays out of Telegram.
	await harness.prompt("tui task");
	await harness.waitForAgentSettled(1);
	assert.equal((await harness.getFauxCalls()).length, 1);
	assert.deepEqual(
		harness.telegram.getMessages().map((message) => message.markdown),
		[refusal],
	);
});

test("/status reports real session usage without invoking the model", async (t) => {
	const harness = await createPiProcessHarness({ responses: [{ content: "status seed reply" }] });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	harness.telegram.receiveText("seed status data");
	await harness.telegram.waitForText(
		(message) => message.kind === "message" && message.markdown === "status seed reply",
	);
	await harness.waitForIdle();
	harness.telegram.receiveText("/status");
	const status = await harness.telegram.waitForText(
		(message) => message.kind === "message" && message.markdown.startsWith("**Status**"),
	);
	await harness.waitForIdle();

	assert.equal(status.silent, false);
	assert.match(status.markdown, /\*\*Model\*\* — `pi-telegram-test\/faux-1`\n- \*\*Thinking\*\* — `high`\n/);
	// The faux provider reports prompt tokens as input (↑) or simulated cache traffic (R/W).
	assert.match(status.markdown, /\*\*Tokens\*\* — (?=.*↓\d)(?=.*[↑RW]\d)/);
	assert.match(status.markdown, /\*\*Context\*\* — \d+\.\d+% \/ 128k/);
	assert.equal((await harness.getFauxCalls()).length, 1);
});

test("/model lists models and switches by exact or unique partial name", async (t) => {
	const harness = await createPiProcessHarness({ responses: [{ content: "reply" }] });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	await command(
		harness,
		"/model",
		"**Models** — `/model <name>` to switch\n\n- ● `pi-telegram-test/faux-1`\n- `pi-telegram-test/faux-1-mini`",
	);
	await command(
		harness,
		"/model FAUX",
		"`FAUX` matches several:\n\n- `pi-telegram-test/faux-1`\n- `pi-telegram-test/faux-1-mini`",
	);
	await command(harness, "/model gpt", "No match for `gpt`. Run /model to list the options.");

	// The mini model cannot think, so the level drops to off.
	await command(harness, "/model mini", "✅ Model: `pi-telegram-test/faux-1-mini` · thinking `off`");
	harness.telegram.receiveText("hello");
	await harness.telegram.waitForText((message) => message.kind === "message" && message.markdown === "reply");
	await harness.waitForIdle();
	assert.deepEqual(
		(await harness.getFauxCalls()).map((call) => call.model.id),
		["faux-1-mini"],
	);

	// An exact name, with or without the provider, wins over the longer one containing it.
	await command(harness, "/model faux-1", "✅ Model: `pi-telegram-test/faux-1` · thinking `off`");
	await command(harness, "/model pi-telegram-test/faux-1", "✅ Model: `pi-telegram-test/faux-1` · thinking `off`");
});

test("/model offers only the models pi is scoped to", async (t) => {
	const harness = await createPiProcessHarness({ responses: [], scopedModels: "pi-telegram-test/faux-1" });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	await command(harness, "/model", "**Models** — `/model <name>` to switch\n\n- ● `pi-telegram-test/faux-1`");
	await command(harness, "/model mini", "No match for `mini`. Run /model to list the options.");
});

test("/thinking lists the model's levels and sets one", async (t) => {
	const harness = await createPiProcessHarness({ responses: [{ content: "reply" }] });
	t.after(async () => {
		await harness.dispose();
		assert.deepEqual(harness.extensionErrors, []);
	});

	await command(
		harness,
		"/thinking",
		"**Thinking** — `/thinking <level>` to switch\n\n- `off`\n- `minimal`\n- `low`\n- `medium`\n- ● `high`",
	);
	await command(harness, "/thinking xhigh", "No match for `xhigh`. Run /thinking to list the options.");
	await command(harness, "/thinking med", "✅ Thinking: `medium`");
	harness.telegram.receiveText("hello");
	await harness.telegram.waitForText((message) => message.kind === "message" && message.markdown === "reply");
	await harness.waitForIdle();
	assert.deepEqual(
		(await harness.getFauxCalls()).map((call) => call.reasoning),
		["medium"],
	);
});

/** Sends a command from Telegram and checks the next message is exactly `reply`. */
async function command(harness: PiProcessHarness, text: string, reply: string) {
	const earlier = new Set(harness.telegram.getMessages().map((message) => message.messageId));
	harness.telegram.receiveText(text);
	const next = await harness.telegram.waitForText(
		(message) => message.kind === "message" && !earlier.has(message.messageId),
	);
	assert.equal(next.markdown, reply);
}
