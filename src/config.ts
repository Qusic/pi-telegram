// Loads telegram.json from pi's config directory at construction, persists on update.

import { readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

interface TelegramConfig {
	apiRoot?: string;
	botToken?: string;
	allowedUserId?: number;
	lastUpdateId?: number;
	downloadDir?: string;
}

async function readConfig(path: string): Promise<TelegramConfig> {
	const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return "{}";
		throw error;
	});
	try {
		return JSON.parse(content) as TelegramConfig;
	} catch (error) {
		throw new Error(`Telegram bridge: ${path} is not valid JSON. ${(error as Error).message}`);
	}
}

type ConfigManager = {
	readonly path: string;
	/** Where files sent from Telegram are saved: `downloadDir`, or the system temp directory. */
	readonly downloadDir: string;
	get(): TelegramConfig;
	update(patch: Partial<TelegramConfig>): Promise<void>;
};

export async function createConfig(): Promise<ConfigManager> {
	const path = join(getAgentDir(), "telegram.json");
	let config = await readConfig(path);
	if (!config.botToken) {
		throw new Error(
			`Telegram bridge: ${path} missing "botToken". ` +
				`Create the file with {"botToken": "<bot-token-from-BotFather>"} and restart. ` +
				`Optionally set "allowedUserId" too — if omitted, pi will show the sender's user id as a warning when the bot first receives a DM.`,
		);
	}
	const downloadDir = config.downloadDir?.replace(/^~(?=$|[\\/])/, homedir()) ?? tmpdir();
	if (!isAbsolute(downloadDir)) {
		throw new Error(`Telegram bridge: "downloadDir" in ${path} must be an absolute path or start with ~/.`);
	}
	return {
		path,
		downloadDir: resolve(downloadDir),
		get: () => config,
		update: async (patch) => {
			config = { ...config, ...patch };
			await writeFile(path, `${JSON.stringify(config, null, "\t")}\n`, "utf8");
		},
	};
}
