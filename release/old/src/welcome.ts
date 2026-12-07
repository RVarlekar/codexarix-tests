/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Codexarix. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { displayName, getConfig, OllamaClient } from './ollama';

const DONE = 'codexarix.welcome.done';
const NEVER = 'codexarix.welcome.never';
const LAST_SHOWN = 'codexarix.welcome.lastShown';
const DAY = 24 * 60 * 60 * 1000;

/** Models offered on first run: one to code with, one small one that also sees images. */
const STARTER_MODELS = [
	{ name: 'qwen3-coder:30b', note: 'about 19 GB; best for coding, needs 32 GB of memory' },
	{ name: 'gemma3:4b', note: 'about 3 GB; small, also reads screenshots' },
];

/**
 * First run: Codexarix AI needs Ollama (its local engine), a chat model and, for inline suggestions, the
 * suggestion model. Until they are there, says so at start-up (at most once a day) with what to do: download
 * Ollama, or install a model, which Ollama downloads with progress shown. Once they are there it is never
 * shown again. Not in the browser, where the server's owner sets up the engine.
 */
export function registerWelcome(context: vscode.ExtensionContext, client: OllamaClient, onReady: () => unknown): vscode.Disposable {
	const show = async (manual: boolean) => {
		if (!manual && (vscode.env.uiKind === vscode.UIKind.Web || context.globalState.get(DONE) || context.globalState.get(NEVER)
			|| Date.now() - context.globalState.get<number>(LAST_SHOWN, 0) < DAY)) {
			return;
		}
		if (!await client.isRunning()) {
			await context.globalState.update(LAST_SHOWN, Date.now());
			const choice = await vscode.window.showInformationMessage(
				'Codexarix AI runs on Ollama, a free AI engine that stays on this PC, and it is not running. Install Ollama (or start it from the Start menu), then check again.',
				'Download Ollama', 'Check Again', 'Don\'t Show Again');
			if (choice === 'Download Ollama') {
				await vscode.env.openExternal(vscode.Uri.parse('https://ollama.com/download'));
			} else if (choice === 'Check Again') {
				await show(true);
			} else if (choice === 'Don\'t Show Again') {
				await context.globalState.update(NEVER, true);
			}
			return;
		}
		const models = await client.listModels(undefined, true).catch(() => undefined);
		if (!models) {
			return;
		}
		if (!models.some(m => m.capabilities.includes('completion'))) {
			await context.globalState.update(LAST_SHOWN, Date.now());
			const choice = await vscode.window.showInformationMessage(
				'Ollama is running but has no chat model yet. Install one (Ollama downloads it; you can keep working):',
				...STARTER_MODELS.map(m => `Install ${displayName(m.name)}`), 'Don\'t Show Again');
			const model = STARTER_MODELS.find(m => choice === `Install ${displayName(m.name)}`);
			if (model) {
				if (await pull(client, model.name, model.note)) {
					onReady();
					await show(true);
				}
			} else if (choice === 'Don\'t Show Again') {
				await context.globalState.update(NEVER, true);
			}
			return;
		}
		// Inline suggestions use their own small model (codexarix.ai.completionModel).
		const { inlineEnabled, completionModel } = getConfig();
		if (inlineEnabled && !models.some(m => m.name === completionModel || m.name === `${completionModel}:latest`)) {
			await context.globalState.update(LAST_SHOWN, Date.now());
			const choice = await vscode.window.showInformationMessage(
				`Chat is ready. Inline suggestions as you type use ${displayName(completionModel)}, which is not installed yet.`,
				`Install ${displayName(completionModel)}`, 'Turn Off Inline Suggestions', 'Not Now');
			if (choice === `Install ${displayName(completionModel)}`) {
				if (await pull(client, completionModel, 'a small model for suggestions')) {
					await context.globalState.update(DONE, true);
					onReady();
				}
			} else if (choice === 'Turn Off Inline Suggestions') {
				await vscode.workspace.getConfiguration('codexarix.ai').update('inlineSuggestions.enabled', false, vscode.ConfigurationTarget.Global);
				await context.globalState.update(DONE, true);
			}
			return;
		}
		await context.globalState.update(DONE, true);
		if (manual) {
			vscode.window.showInformationMessage('Codexarix AI is ready: Ollama is running with a chat model and the inline suggestion model.');
		}
	};
	const first = setTimeout(() => show(false), 5_000);
	return vscode.Disposable.from(
		{ dispose: () => clearTimeout(first) },
		vscode.commands.registerCommand('codexarix.ai.setUp', () => show(true)),
	);
}

/** Has Ollama download a model, with progress in a notification; true when it finished. */
async function pull(client: OllamaClient, model: string, note: string): Promise<boolean> {
	try {
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${displayName(model)} (${note})`, cancellable: true }, async (progress, token) => {
			// Ollama reports each layer ("pulling <digest>") on its own: the bar shows all of them together.
			const layers = new Map<string, { completed: number; total: number }>();
			let reported = 0;
			await client.pull(model, (status, completed, total) => {
				if (completed !== undefined && total) {
					layers.set(status, { completed, total });
					let done = 0;
					let all = 0;
					for (const layer of layers.values()) {
						done += layer.completed;
						all += layer.total;
					}
					const percent = Math.floor(done / all * 100);
					progress.report({ message: `downloading ${percent}%`, increment: Math.max(0, percent - reported) });
					reported = Math.max(reported, percent);
				} else {
					progress.report({ message: status });
				}
			}, token);
		});
	} catch (err) {
		if (!(err instanceof vscode.CancellationError)) {
			vscode.window.showErrorMessage(`Could not install ${displayName(model)}: ${(err as Error).message}`);
		}
		return false;
	}
	vscode.window.showInformationMessage(`${displayName(model)} is installed.`);
	return true;
}
