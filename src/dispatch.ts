// Routes incoming Telegram messages: built-in slash commands first, then
// fall through to the agent as a regular turn.
//
// /new and /resume <n> need ctx.newSession() / switchSession(), which only
// exist on ExtensionCommandContext. dispatch's ctx is a regular
// ExtensionContext (event handler), so we stash a closure in `pendingAction`
// and fire `/telegram-execute-action` to bounce through a registered command
// handler whose ctx has the right type.

import { type Api, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	SessionInfo,
} from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { type createApi, MAX_MESSAGE_LENGTH } from "./api.ts";
import { buildPrompt } from "./prompt.ts";
import type { createTurn } from "./turn.ts";
import type { TelegramMessage } from "./types.ts";
import { formatTokens, lastAssistantText } from "./utils.ts";

type Dispatcher = (messages: TelegramMessage[], ctx: ExtensionContext) => Promise<void>;

type PendingTelegramAction = (ctx: ExtensionCommandContext) => Promise<void>;

/** Commands published to the Telegram bot menu at boot. */
const BOT_COMMANDS = [
	{ command: "new", description: "Start a new session" },
	{ command: "resume", description: "List or resume sessions: /resume [n]" },
	{ command: "stop", description: "Abort current turn" },
	{ command: "status", description: "Show usage info" },
	{ command: "compact", description: "Compact conversation" },
	{ command: "model", description: "List or switch models: /model [name]" },
	{ command: "thinking", description: "List or switch thinking levels: /thinking [level]" },
	{ command: "skills", description: "List available skills" },
];

interface DispatcherDeps {
	pi: ExtensionAPI;
	api: ReturnType<typeof createApi>;
	turn: ReturnType<typeof createTurn>;
}

export function createDispatcher(deps: DispatcherDeps): Dispatcher {
	const { pi, api, turn } = deps;

	// Cache last /resume listing for index lookup; per-closure (cleared on session swap).
	let lastList: SessionInfo[] | undefined;

	// Closure queued by /new or /resume <n>, drained by /telegram-execute-action.
	let pendingAction: PendingTelegramAction | undefined;

	pi.registerCommand("telegram-execute-action", {
		description: "(internal) execute a queued Telegram-initiated session action",
		handler: async (_args, ctx) => {
			const action = pendingAction;
			pendingAction = undefined;
			if (action) await action(ctx);
		},
	});

	/** Bounce through a registered command so the handler gets an
	 *  ExtensionCommandContext (with newSession/switchSession). Opt into
	 *  command dispatch so the internal command is not sent to the LLM. */
	function trampoline(action: PendingTelegramAction): void {
		pendingAction = action;
		pi.sendUserMessage("/telegram-execute-action", { expandPromptTemplates: true });
	}

	// Publish the bot menu once. Telegram persists this server-side; a network
	// blip just leaves the previous menu in place.
	void api.call("setMyCommands", { commands: BOT_COMMANDS }).catch(() => {});

	return async function dispatch(messages, ctx) {
		const firstMessage = messages[0];
		if (!firstMessage) return;
		const rawText = messages.map((m) => (m.text || m.caption || "").trim()).find((t) => t.length > 0) || "";
		const lower = rawText.toLowerCase();
		const reply = (text: string) => api.sendText(firstMessage.chat.id, text);
		const requireIdle = async (action: string): Promise<boolean> => {
			if (ctx.isIdle()) return true;
			await reply(`Cannot ${action} while pi is busy. Send /stop first.`);
			return false;
		};
		/** The option `query` names, or undefined after telling the user why there is none. */
		const choose = async <T>(command: string, options: Map<string, T>, query: string): Promise<T | undefined> => {
			const [only, ...others] = findNames([...options.keys()], query);
			if (only !== undefined && others.length === 0) return options.get(only);
			await reply(
				only === undefined
					? `No match for ${code(query)}. Run ${command} to list the options.`
					: section(
							`${code(query)} matches several:`,
							[only, ...others].map((name) => `- ${code(name)}`),
						),
			);
			return undefined;
		};

		if (lower === "/new") {
			if (!(await requireIdle("start new session"))) return;
			trampoline(async (cmdCtx) => {
				const result = await cmdCtx.newSession();
				await reply(result.cancelled ? "New session cancelled." : "✅ New session started.");
			});
			return;
		}

		if (lower === "/resume") {
			const all = await SessionManager.list(ctx.sessionManager.getCwd(), ctx.sessionManager.getSessionDir());
			const currentFile = ctx.sessionManager.getSessionFile();
			lastList = all.slice(0, 20);
			if (lastList.length === 0) {
				await reply("No sessions found.");
				return;
			}
			const lines = lastList.map((s, i) => {
				const marker = s.path === currentFile ? "● " : "";
				const date = s.modified.toLocaleString(undefined, {
					month: "short",
					day: "numeric",
					hour: "2-digit",
					minute: "2-digit",
				});
				const title = (s.name || s.firstMessage).replace(/\s+/g, " ").slice(0, 60);
				return `- ${marker}/resume${i + 1} — ${code(title)} · ${s.messageCount} msg · ${date}`;
			});
			await reply(section("**Sessions** — tap to switch", lines));
			return;
		}

		const resumeNumber = lower.match(/^\/resume\s*(\d+)$/)?.[1];
		if (resumeNumber !== undefined) {
			if (!(await requireIdle("resume"))) return;
			const idx = parseInt(resumeNumber, 10) - 1;
			const target = lastList?.[idx];
			if (!target) {
				await reply("Invalid index. Run /resume to list sessions first.");
				return;
			}
			const label = (target.name || target.firstMessage).replace(/\s+/g, " ").slice(0, 80);
			trampoline(async (cmdCtx) => {
				// Within the resumed session's context, grab its last reply to mirror to the chat.
				let recap: string | undefined;
				const result = await cmdCtx.switchSession(target.path, {
					withSession: async (newCtx) => {
						recap = lastAssistantText(newCtx.sessionManager.getBranch());
					},
				});
				if (result.cancelled) {
					await reply("Resume cancelled.");
					return;
				}
				await reply(`✅ Resumed: ${code(label)}`);
				if (recap) await api.sendText(firstMessage.chat.id, truncateRecap(recap));
			});
			return;
		}

		if (lower === "/stop") {
			const hadActive = turn.abort();
			await reply(hadActive ? "Aborted current turn." : "No active turn.");
			return;
		}

		if (lower === "/status") {
			await reply(buildStatusReport(ctx, pi.getThinkingLevel()));
			return;
		}

		if (lower === "/compact") {
			if (!(await requireIdle("compact"))) return;
			ctx.compact({
				onComplete: () => {
					void reply("✅ Compaction completed.");
				},
				onError: (error) => {
					const message = error instanceof Error ? error.message : String(error);
					void reply(`⚠️ Compaction failed: ${message}`);
				},
			});
			await reply("⏳ Compaction started…");
			return;
		}

		const modelCommand = rawText.match(/^\/model(?:\s+(.+))?$/i);
		if (modelCommand) {
			const available =
				ctx.scopedModels.length > 0 ? ctx.scopedModels.map((scoped) => scoped.model) : ctx.modelRegistry.getAvailable();
			const models = new Map(available.map((model) => [modelName(model), model]));
			const query = modelCommand[1];
			if (!query) {
				const current = ctx.model && modelName(ctx.model);
				await reply(listing("**Models** — `/model <name>` to switch", [...models.keys()], current));
				return;
			}
			if (!(await requireIdle("switch models"))) return;
			const model = await choose("/model", models, query);
			if (!model) return;
			if (!(await pi.setModel(model))) {
				await reply(`⚠️ No API key for ${code(modelName(model))}.`);
				return;
			}
			await reply(`✅ Model: ${code(modelName(model))} · thinking ${code(pi.getThinkingLevel())}`);
			return;
		}

		const thinkingCommand = rawText.match(/^\/thinking(?:\s+(.+))?$/i);
		if (thinkingCommand) {
			const levels = ctx.model ? getSupportedThinkingLevels(ctx.model) : ["off" as const];
			const query = thinkingCommand[1];
			if (!query) {
				await reply(listing("**Thinking** — `/thinking <level>` to switch", levels, pi.getThinkingLevel()));
				return;
			}
			if (!(await requireIdle("switch thinking levels"))) return;
			const level = await choose("/thinking", new Map(levels.map((name) => [name, name])), query);
			if (!level) return;
			pi.setThinkingLevel(level);
			await reply(`✅ Thinking: ${code(level)}`);
			return;
		}

		if (lower === "/skills") {
			const skills = pi
				.getCommands()
				.filter((cmd) => cmd.source === "skill")
				.map((cmd) => `- /${cmd.name} — ${cmd.description || "no description"}`);
			await reply(skills.length > 0 ? section("**Skills**", skills) : "No skills available.");
			return;
		}

		// Extension commands may open dialogs only the TUI can answer, and the bridge
		// cannot tell whether they start a run, so they stay in pi itself.
		const command = rawText.match(/^\/\S+/)?.[0];
		if (command && pi.getCommands().some((cmd) => cmd.source === "extension" && `/${cmd.name}` === command)) {
			await reply(`${code(command)} is a pi command; run it in pi itself.`);
			return;
		}

		// Default: forward as a regular agent turn. A location, contact etc. has nothing to forward.
		const prompt = await buildPrompt(api, messages);
		if (prompt.length > 0) turn.submit(firstMessage.chat.id, prompt, ctx);
	};
}

// Keep the tail (the conclusion matters most) and flag the cut; full history is in the TUI.
function truncateRecap(text: string): string {
	if (text.length <= MAX_MESSAGE_LENGTH) return text;
	const notice = "…(truncated — open the TUI for full history)\n\n";
	return notice + text.slice(-(MAX_MESSAGE_LENGTH - notice.length)).trimStart();
}

// Inline-code dynamic text (model ids, titles, costs) so Rich Message markdown
// can't mis-parse it; backticks are neutralized.
function code(text: string): string {
	return `\`${text.replaceAll("`", "ʼ")}\``;
}

/** Names `query` picks out: an exact match (a model's bare id counts), else every name containing it. */
function findNames(names: string[], query: string): string[] {
	const q = query.toLowerCase();
	const exact = names.find((name) => name.toLowerCase() === q || name.toLowerCase().endsWith(`/${q}`));
	return exact ? [exact] : names.filter((name) => name.toLowerCase().includes(q));
}

function modelName(model: Model<Api>): string {
	return `${model.provider}/${model.id}`;
}

/** A titled list with the current item marked. */
function listing(heading: string, items: string[], current: string | undefined): string {
	return section(
		heading,
		items.map((item) => `- ${item === current ? "● " : ""}${code(item)}`),
	);
}

/** A titled message: heading, blank line, then body lines. */
function section(heading: string, body: string[]): string {
	return [heading, "", ...body].join("\n");
}

function buildStatusReport(ctx: ExtensionContext, thinkingLevel: string): string {
	let totalInput = 0,
		totalOutput = 0,
		totalCacheRead = 0,
		totalCacheWrite = 0,
		totalCost = 0;
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		totalInput += entry.message.usage.input;
		totalOutput += entry.message.usage.output;
		totalCacheRead += entry.message.usage.cacheRead;
		totalCacheWrite += entry.message.usage.cacheWrite;
		totalCost += entry.message.usage.cost.total;
	}
	const usage = ctx.getContextUsage();
	const rows: string[] = [];
	if (ctx.model) rows.push(`- **Model** — ${code(modelName(ctx.model))}`);
	rows.push(`- **Thinking** — ${code(thinkingLevel)}`);
	const tokenParts: string[] = [];
	if (totalInput) tokenParts.push(`↑${formatTokens(totalInput)}`);
	if (totalOutput) tokenParts.push(`↓${formatTokens(totalOutput)}`);
	if (totalCacheRead) tokenParts.push(`R${formatTokens(totalCacheRead)}`);
	if (totalCacheWrite) tokenParts.push(`W${formatTokens(totalCacheWrite)}`);
	if (tokenParts.length > 0) rows.push(`- **Tokens** — ${tokenParts.join(" ")}`);
	const usingSubscription = ctx.model ? ctx.modelRegistry.isUsingOAuth(ctx.model) : false;
	if (totalCost || usingSubscription)
		rows.push(`- **Cost** — ${code(`$${totalCost.toFixed(3)}`)}${usingSubscription ? " · sub" : ""}`);
	if (usage) {
		const contextWindow = usage.contextWindow ?? ctx.model?.contextWindow ?? 0;
		const percent = usage.percent !== null ? `${usage.percent.toFixed(1)}%` : "?";
		rows.push(`- **Context** — ${percent} / ${formatTokens(contextWindow)}`);
	} else {
		rows.push("- **Context** — unknown");
	}
	return rows.length === 0 ? "No usage data yet." : section("**Status**", rows);
}
