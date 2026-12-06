import {
	App,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	requestUrl,
} from "obsidian";
import * as yaml from "yaml";
import { getBaseUrl } from "../shared/host";
import { isMissingArticle, readNote, type Publication } from "../shared/publishing";

type Note = ReturnType<typeof readNote>;

interface PrivateplotSettings {
	instanceHost: string;
	authToken: string;
	concurrency: number;
}

const DEFAULT_SETTINGS: PrivateplotSettings = {
	instanceHost: "",
	authToken: "",
	concurrency: 5,
};

export default class PrivateplotPlugin extends Plugin {
	settings!: PrivateplotSettings;
	private readonly pending = new Set<TFile>();

	async onload() {
		await this.loadSettings();

		// Add ribbon icon for quick publish
		this.addRibbonIcon(
			"paper-plane",
			"Publish to PrivatePlot",
			async (evt: MouseEvent) => {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile && activeFile.extension === "md") {
					await this.publishArticle(activeFile);
				} else {
					new Notice("Please open a markdown file to publish");
				}
			}
		);

		// Add command to publish current file
		this.addCommand({
			id: "publish-to-privateplot",
			name: "Publish current file to PrivatePlot",
			checkCallback: (checking: boolean) => {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile && activeFile.extension === "md") {
					if (!checking) {
						this.publishArticle(activeFile);
					}
					return true;
				}
				return false;
			},
		});

		// Add command to delete article from PrivatePlot
		this.addCommand({
			id: "delete-from-privateplot",
			name: "Delete current file from PrivatePlot",
			checkCallback: (checking: boolean) => {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile && activeFile.extension === "md") {
					if (!checking) {
						this.deleteArticle(activeFile);
					}
					return true;
				}
				return false;
			},
		});

		// Add settings tab
		this.addSettingTab(new PrivateplotSettingTab(this.app, this));
	}

	onunload() {
		// Nothing to clean up
	}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			await this.loadData()
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private async withNote(file: TFile, action: (note: Note, settings: PrivateplotSettings) => Promise<void>) {
		const settings = { ...this.settings };
		if (!settings.instanceHost || !settings.authToken) {
			new Notice("Please configure PrivatePlot settings first");
			return;
		}
		if (this.pending.has(file)) {
			new Notice("A PrivatePlot operation is already in progress for this note");
			return;
		}
		this.pending.add(file);
		try {
			settings.instanceHost = getBaseUrl(settings.instanceHost);
			const note = readNote(await this.app.vault.read(file), yaml);
			await action(note, settings);
		} catch (error) {
			new Notice(String(error));
		} finally {
			this.pending.delete(file);
		}
	}

	private async requestArticle(settings: PrivateplotSettings, method: string, id?: string, article?: ReturnType<Note["article"]>) {
		const url = new URL(settings.instanceHost + "/api/internal/article");
		if (id) url.searchParams.set("id", id);
		return requestUrl({
			url: url.href,
			method,
			headers: { "X-Internal-Auth-Token": settings.authToken },
			contentType: "application/json",
			body: article && JSON.stringify(article),
			throw: false,
		});
	}

	private async savePublication(file: TFile, original: Note, publication: Publication | null) {
		const update = (text: string) => {
			const latest = readNote(text, yaml);
			if (latest.id !== original.id || latest.host !== original.host) {
				throw new Error("The note's publication metadata changed during the request");
			}
			return latest.withPublication(publication);
		};
		if (typeof this.app.vault.process === "function") {
			await this.app.vault.process(file, update);
		} else {
			// Older supported versions of Obsidian predate Vault.process.
			await this.app.vault.modify(file, update(await this.app.vault.read(file)));
		}
	}

	public async publishArticle(file: TFile) {
		await this.withNote(file, async (note, settings) => {
			if (note.draft && !await this.confirmPublishDraft()) {
				new Notice("Publishing cancelled");
				return;
			}
			const article = note.article(file.basename);
			const id = note.publishedId(settings.instanceHost);
			new Notice(`Publishing ${article.title}...`);
			let response = await this.requestArticle(settings, id ? "PATCH" : "PUT", id, article);
			if (id && isMissingArticle(response.status, response.text)) {
				response = await this.requestArticle(settings, "PUT", undefined, article);
			}
			if (response.status < 200 || response.status >= 300) {
				throw new Error(`Failed to publish (${response.status}): ${response.text}`);
			}
			const savedId = response.json?.id;
			if (typeof savedId !== "string" || !savedId) throw new Error("The server did not return an article ID");
			try {
				await this.savePublication(file, note, {
					id: savedId,
					host: settings.instanceHost,
					publishedAt: new Date().toISOString(),
				});
			} catch (error) {
				new Notice(`Published article ${savedId}, but could not save its metadata: ${error}`);
				return;
			}
			new Notice(`Successfully published ${article.title}`);
		});
	}

	public async deleteArticle(file: TFile) {
		await this.withNote(file, async (note, settings) => {
			if (!note.id) throw new Error("No article ID found in frontmatter");
			if (!note.publishedId(settings.instanceHost)) throw new Error("Article was published to a different host");
			if (!await this.confirmDelete(note.title || file.basename)) {
				new Notice("Delete operation cancelled");
				return;
			}
			const response = await this.requestArticle(settings, "DELETE", note.id);
			if (response.status !== 204 && !isMissingArticle(response.status, response.text)) {
				throw new Error(`Failed to delete (${response.status}): ${response.text}`);
			}
			await this.savePublication(file, note, null);
			new Notice(response.status === 404 ? "Article was already absent on the server" : "Article deleted successfully");
		});
	}

	/**
	 * Shows a confirmation dialog for deleting an article
	 */
	async confirmDelete(title: string): Promise<boolean> {
		return new Promise((resolve) => {
			const modal = new ConfirmModal(
				this.app,
				`Are you sure you want to delete "${title}"?`,
				"This action cannot be undone.",
				"Delete",
				(result) => resolve(result)
			);
			modal.open();
		});
	}

	/**
	 * Shows a confirmation dialog for publishing a draft
	 */
	async confirmPublishDraft(): Promise<boolean> {
		return new Promise((resolve) => {
			const modal = new ConfirmModal(
				this.app,
				"This file is marked as a draft",
				"Do you still want to publish it?",
				"Publish",
				(result) => resolve(result)
			);
			modal.open();
		});
	}
}

class ConfirmModal extends Modal {
	private result: (value: boolean) => void;
	private confirmed = false;
	private title: string;
	private message: string;
	private confirmText: string;

	constructor(
		app: App,
		title: string,
		message: string,
		confirmText: string,
		result: (value: boolean) => void
	) {
		super(app);
		this.title = title;
		this.message = message;
		this.confirmText = confirmText;
		this.result = result;
	}

	onOpen() {
		const { contentEl } = this;

		contentEl.createEl("h2", { text: this.title });
		contentEl.createEl("p", { text: this.message });

		const buttonContainer = contentEl.createDiv({
			cls: "modal-button-container",
		});

		buttonContainer
			.createEl("button", { text: "Cancel" })
			.addEventListener("click", () => {
				this.close();
			});

		buttonContainer
			.createEl("button", {
				cls: "mod-warning",
				text: this.confirmText,
			})
			.addEventListener("click", () => {
				this.confirmed = true;
				this.close();
			});
	}

	onClose() {
		this.result(this.confirmed);
		const { contentEl } = this;
		contentEl.empty();
	}
}

class PrivateplotSettingTab extends PluginSettingTab {
	plugin: PrivateplotPlugin;

	constructor(app: App, plugin: PrivateplotPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "PrivatePlot Settings" });

		new Setting(containerEl)
			.setName("Instance Host")
			.setDesc(
				'The URL of your PrivatePlot instance (e.g. "example.com" or "localhost:3000")'
			)
			.addText((text) =>
				text
					.setPlaceholder("Enter your PrivatePlot host")
					.setValue(this.plugin.settings.instanceHost)
					.onChange(async (value) => {
						this.plugin.settings.instanceHost = value;
						await this.plugin.saveSettings();
					})
			);

		let tokenInput: HTMLInputElement | undefined;
		new Setting(containerEl)
			.setName("Auth Token")
			.setDesc("Your PrivatePlot authentication token")
			.addText((text) => {
				tokenInput = text.inputEl;
				text.inputEl.type = "password";
				text.inputEl.autocomplete = "off";
				text
					.setPlaceholder("Enter your auth token")
					.setValue(this.plugin.settings.authToken)
					.onChange(async (value) => {
						this.plugin.settings.authToken = value.trim();
						await this.plugin.saveSettings();
					});
			})
			.addExtraButton((button) => {
				button
					.setIcon("eye")
					.setTooltip("Show auth token")
					.onClick(() => {
						if (!tokenInput) return;
						const hidden = tokenInput.type === "password";
						tokenInput.type = hidden ? "text" : "password";
						button
							.setIcon(hidden ? "eye-off" : "eye")
							.setTooltip(hidden ? "Hide auth token" : "Show auth token");
					});
			});

		new Setting(containerEl)
			.setName("Concurrency")
			.setDesc(
				"Maximum number of concurrent requests (for bulk operations)"
			)
			.addSlider((slider) =>
				slider
					.setLimits(1, 20, 1)
					.setValue(this.plugin.settings.concurrency)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.concurrency = value;
						await this.plugin.saveSettings();
					})
			);
	}
}
