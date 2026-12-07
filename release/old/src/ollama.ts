/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Codexarix. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as http from 'http';
import * as https from 'https';
import * as vscode from 'vscode';

export interface OllamaModel {
	readonly name: string;
	readonly size: number;
	readonly family: string;
	readonly parameterSize: string;
	readonly capabilities: readonly string[];
	readonly contextLength: number | undefined;
}

export interface OllamaToolCall {
	readonly function: { readonly name: string; readonly arguments: Record<string, unknown> };
}

export interface OllamaMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string;
	images?: string[];
	tool_calls?: OllamaToolCall[];
	tool_name?: string;
}

export interface OllamaTool {
	readonly type: 'function';
	readonly function: { readonly name: string; readonly description: string; readonly parameters: object };
}

export interface OllamaChatChunk {
	/** `thinking`: a thinking model's thoughts, apart from its answer (newer Ollama). */
	readonly message?: { readonly content?: string; readonly thinking?: string; readonly tool_calls?: OllamaToolCall[] };
	readonly done: boolean;
	readonly error?: string;
}

/** Codexarix names for the local models; the real Ollama names stay in settings and requests. */
const DEFAULT_MODEL_NAMES: Record<string, string> = {
	'qwen3-coder:30b': 'RJ-1 Pro',
	'qwen2.5-coder:7b': 'RJ-2 Coder',
	'qwen2.5-coder:1.5b': 'RJ-3 Fast',
	'llama3.1:8b': 'RJ-4 General',
	'gemma3:4b': 'RJ-5 Lite',
	'blender-builder:latest': 'RJ-6 Blender',
	'ceh-recon:latest': 'RJ-7 Recon',
	'ceh-tutor:latest': 'RJ-8 Tutor',
	'nomic-embed-text:latest': 'RJ-9 Embed',
	// Built by Codexarix SQL from qwen3-coder:30b (see extensions/codexarix-sql/src/sqlModel.ts).
	'codexarix-sql:latest': 'RJ-10 SQL',
};

/** The name shown for an Ollama model (`codexarix.ai.modelNames` overrides the defaults). */
export function displayName(model: string | undefined): string {
	if (!model) {
		return 'no model';
	}
	const names = { ...DEFAULT_MODEL_NAMES, ...vscode.workspace.getConfiguration('codexarix.ai').get<Record<string, string>>('modelNames', {}) };
	return names[model] ?? names[`${model}:latest`] ?? model;
}

/** Models listed in order of preference when the configured chat model is not installed. */
const PREFERRED_CHAT_MODELS = ['qwen3-coder:30b', 'qwen2.5-coder:32b', 'qwen2.5-coder:14b', 'qwen2.5-coder:7b', 'llama3.1:8b'];

export function getConfig() {
	const config = vscode.workspace.getConfiguration('codexarix.ai');
	return {
		endpoint: config.get<string>('endpoint', 'http://127.0.0.1:11434').replace(/\/+$/, ''),
		chatModel: config.get<string>('chatModel', 'qwen3-coder:30b'),
		completionModel: config.get<string>('completionModel', 'qwen2.5-coder:1.5b'),
		embeddingModel: config.get<string>('embeddingModel', 'nomic-embed-text'),
		// One context size for every chat request: Ollama reloads the whole model when num_ctx changes.
		chatContextLength: Math.max(config.get<number>('chatContextLength', 8192), config.get<number>('agent.contextLength', 16384)),
		keepAlive: config.get<string>('keepAlive', '30m'),
		inlineEnabled: config.get<boolean>('inlineSuggestions.enabled', true),
		inlineDebounceMs: config.get<number>('inlineSuggestions.debounceMs', 250),
	};
}

export class OllamaError extends Error { }

export class OllamaClient {

	private modelCache: { readonly at: number; readonly models: OllamaModel[] } | undefined;

	async listModels(token?: vscode.CancellationToken, force = false): Promise<OllamaModel[]> {
		if (!force && this.modelCache && Date.now() - this.modelCache.at < 30_000) {
			return this.modelCache.models;
		}
		const tags = await this.request<{ models: { name: string; size: number; details?: { family?: string; parameter_size?: string } }[] }>('GET', '/api/tags', undefined, token);
		const models = await Promise.all(tags.models.map(async m => {
			let capabilities: string[] = ['completion'];
			let contextLength: number | undefined;
			try {
				const show = await this.request<{ capabilities?: string[]; model_info?: Record<string, unknown> }>('POST', '/api/show', { model: m.name }, token);
				capabilities = show.capabilities ?? capabilities;
				const ctxKey = Object.keys(show.model_info ?? {}).find(k => k.endsWith('.context_length'));
				contextLength = ctxKey ? Number(show.model_info![ctxKey]) : undefined;
			} catch {
				// Older servers have no /api/show capabilities; assume a plain completion model.
			}
			return {
				name: m.name,
				size: m.size,
				family: m.details?.family ?? 'unknown',
				parameterSize: m.details?.parameter_size ?? '',
				capabilities,
				contextLength,
			} satisfies OllamaModel;
		}));
		this.modelCache = { at: Date.now(), models };
		return models;
	}

	/** Installed model names (one cheap request), to notice models being added or removed. */
	async modelNames(token?: vscode.CancellationToken): Promise<string[]> {
		const tags = await this.request<{ models: { name: string }[] }>('GET', '/api/tags', undefined, token);
		return tags.models.map(m => m.name).sort();
	}

	/** The configured chat model, or the best installed one when it is missing. */
	async resolveChatModel(token?: vscode.CancellationToken): Promise<string | undefined> {
		const { chatModel } = getConfig();
		const installed = (await this.listModels(token)).filter(m => m.capabilities.includes('completion'));
		if (installed.some(m => m.name === chatModel)) {
			return chatModel;
		}
		return PREFERRED_CHAT_MODELS.find(name => installed.some(m => m.name === name)) ?? installed[0]?.name;
	}

	/** `think: false` turns a thinking model's thinking off (other models ignore it); undefined leaves the model's default. */
	async *chat(model: string, messages: OllamaMessage[], tools: OllamaTool[] | undefined, options: Record<string, unknown>, token: vscode.CancellationToken, think?: boolean): AsyncIterable<OllamaChatChunk> {
		const { keepAlive } = getConfig();
		const body = { model, messages, tools: tools?.length ? tools : undefined, stream: true, keep_alive: keepAlive, options, think };
		const response = await this.send('POST', '/api/chat', body, token);
		const cancelListener = token.onCancellationRequested(() => response.destroy());
		response.setEncoding('utf8');
		let buffer = '';
		try {
			for await (const piece of response as AsyncIterable<string>) {
				buffer += piece;
				let newline: number;
				while ((newline = buffer.indexOf('\n')) >= 0) {
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line) {
						const chunk = JSON.parse(line) as OllamaChatChunk;
						if (chunk.error) {
							throw new OllamaError(chunk.error);
						}
						yield chunk;
					}
				}
			}
		} catch (err) {
			// Destroying the response to cancel ends the stream with "Premature close".
			throw token.isCancellationRequested ? new vscode.CancellationError() : err;
		} finally {
			cancelListener.dispose();
			response.destroy();
		}
	}

	/** Downloads a model into Ollama (POST /api/pull), reporting each step; cancellation stops it. */
	async pull(model: string, progress: (status: string, completed?: number, total?: number) => void, token: vscode.CancellationToken): Promise<void> {
		const response = await this.send('POST', '/api/pull', { model, stream: true }, token);
		const cancelListener = token.onCancellationRequested(() => response.destroy());
		response.setEncoding('utf8');
		let buffer = '';
		let succeeded = false;
		try {
			for await (const piece of response as AsyncIterable<string>) {
				buffer += piece;
				let newline: number;
				while ((newline = buffer.indexOf('\n')) >= 0) {
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line) {
						const step = JSON.parse(line) as { status?: string; completed?: number; total?: number; error?: string };
						if (step.error) {
							throw new OllamaError(step.error);
						}
						succeeded ||= step.status === 'success';
						progress(step.status ?? '', step.completed, step.total);
					}
				}
			}
		} catch (err) {
			throw token.isCancellationRequested ? new vscode.CancellationError() : err;
		} finally {
			cancelListener.dispose();
			response.destroy();
		}
		if (token.isCancellationRequested) {
			throw new vscode.CancellationError();
		}
		if (!succeeded) {
			throw new OllamaError(`Ollama stopped before ${displayName(model)} finished downloading.`);
		}
		this.modelCache = undefined;
	}

	/** Fill-in-the-middle completion; Ollama applies the model's FIM template when `suffix` is set. */
	async complete(model: string, prefix: string, suffix: string, options: Record<string, unknown>, token: vscode.CancellationToken): Promise<string> {
		const { keepAlive } = getConfig();
		const result = await this.request<{ response: string }>('POST', '/api/generate', { model, prompt: prefix, suffix, stream: false, keep_alive: keepAlive, options }, token);
		return result.response;
	}

	/** Embedding vectors for texts, in order, from an embedding model. */
	async embed(model: string, input: string[], token?: vscode.CancellationToken): Promise<number[][]> {
		const { keepAlive } = getConfig();
		const result = await this.request<{ embeddings?: number[][] }>('POST', '/api/embed', { model, input, keep_alive: keepAlive }, token);
		if (!result.embeddings || result.embeddings.length !== input.length) {
			throw new OllamaError(`${displayName(model)} returned no embeddings.`);
		}
		return result.embeddings;
	}

	async isRunning(): Promise<boolean> {
		try {
			await this.request('GET', '/api/version');
			return true;
		} catch {
			return false;
		}
	}

	private async request<T>(method: string, path: string, body?: unknown, token?: vscode.CancellationToken): Promise<T> {
		const response = await this.send(method, path, body, token);
		return JSON.parse(await readAll(response)) as T;
	}

	/**
	 * An HTTP request to Ollama. Unlike fetch, it has no time limit for the response to start:
	 * on a CPU, reading a long agent conversation can take more than five minutes before the
	 * first token. Only cancellation stops it.
	 */
	private send(method: string, path: string, body: unknown, token: vscode.CancellationToken | undefined): Promise<http.IncomingMessage> {
		const { endpoint } = getConfig();
		const url = new URL(endpoint + path);
		const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
		return new Promise((resolve, reject) => {
			const request = (url.protocol === 'https:' ? https : http).request(url, {
				method,
				headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : undefined,
			}, response => {
				cancel?.dispose();
				if ((response.statusCode ?? 500) < 400) {
					resolve(response);
					return;
				}
				readAll(response).catch(() => '').then(text => {
					let message = text;
					try {
						message = (JSON.parse(text) as { error?: string }).error ?? text;
					} catch {
						// Not JSON; keep the raw text.
					}
					reject(new OllamaError(`Ollama ${response.statusCode}: ${message || response.statusMessage}`));
				});
			});
			const cancel = token?.onCancellationRequested(() => request.destroy(new vscode.CancellationError()));
			request.on('error', err => {
				cancel?.dispose();
				reject(err instanceof vscode.CancellationError ? err : new OllamaError(`Cannot reach Ollama at ${endpoint}. Start Ollama and try again. (${err.message})`));
			});
			request.end(payload);
		});
	}
}

async function readAll(response: http.IncomingMessage): Promise<string> {
	response.setEncoding('utf8');
	let text = '';
	for await (const piece of response as AsyncIterable<string>) {
		text += piece;
	}
	return text;
}
