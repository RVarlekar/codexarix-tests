'use strict';
// The update check (updates.ts) and the first-run set-up (welcome.ts), with vscode, fetch and Ollama stubbed.
// Run: node release_test.cjs (bundles in dist/).
const Module = require('module');
const path = require('path');

const results = [];
const check = (name, cond, detail = '') => results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `\n      ${String(detail).slice(0, 600)}`}`);

const messages = [];
let answer;
const opened = [];
const terminals = [];
const progressTitles = [];
const progressReports = [];
const config = { 'codexarix.ai': {}, update: {} };
const commands = new Map();
let version = '1.142.0';
let uiKind = 1;
const stubs = {
	version: undefined,
	UIKind: { Desktop: 1, Web: 2 },
	ConfigurationTarget: { Global: 1 },
	ProgressLocation: { Notification: 15 },
	CancellationError: class CancellationError extends Error { },
	Uri: { parse: s => ({ toString: () => s }) },
	Disposable: { from: (...d) => ({ dispose: () => d.forEach(x => x.dispose()) }) },
	env: { get uiKind() { return uiKind; }, openExternal: async u => { opened.push(String(u)); return true; } },
	window: {
		showInformationMessage: async (m, ...items) => { messages.push(['info', m, items]); return typeof answer === 'function' ? answer(m, items) : answer; },
		showWarningMessage: async (m, ...items) => { messages.push(['warn', m, items]); return undefined; },
		createTerminal: o => { const t = { name: o.name, sent: [], show() { }, sendText(s) { this.sent.push(s); } }; terminals.push(t); return t; },
		withProgress: async (o, task) => { progressTitles.push(o.title); return task({ report: r => progressReports.push(r) }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) }); },
		showErrorMessage: async m => { messages.push(['error', m, []]); },
	},
	workspace: {
		getConfiguration: section => ({
			get: (k, d) => k in config[section] ? config[section][k] : d,
			update: async (k, v) => { config[section][k] = v; },
		}),
	},
	commands: { registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() { } }; } },
};
Object.defineProperty(stubs, 'version', { get: () => version });
const vscode = stubs;
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const { registerUpdateCheck, compareVersions } = require(path.join(__dirname, 'dist', 'updates.js'));
const { registerWelcome } = require(path.join(__dirname, 'dist', 'welcome.js'));
const { OllamaClient } = require(path.join(__dirname, 'dist', 'ollama.js'));
const http = require('http');

function memento() {
	const m = new Map();
	return { get: (k, d) => m.has(k) ? m.get(k) : d, update: async (k, v) => { m.set(k, v); }, map: m };
}
const log = { info() { } };
let fetched = 0;
let release = { status: 200, body: { tag_name: 'v1.143.0', html_url: 'https://github.com/RVarlekar/codexarix-code/releases/tag/v1.143.0' } };
global.fetch = async (url, init) => {
	fetched++;
	if (release.throws) { throw new Error(release.throws); }
	return { status: release.status, ok: release.status < 300, json: async () => release.body, url, init };
};
const reset = () => { messages.length = 0; opened.length = 0; terminals.length = 0; progressTitles.length = 0; progressReports.length = 0; fetched = 0; answer = undefined; };

(async () => {
	// Versions.
	check('versions compare by major.minor.patch', compareVersions('1.143.0', '1.142.9') > 0 && compareVersions('1.142.0', '1.142.0') === 0 && compareVersions('1.142.0-insider', '1.142.0') === 0 && compareVersions('1.9.0', '1.10.0') < 0 && compareVersions('2.0.0', '1.99.99') > 0);

	// Update check: a newer release is said, with Download opening its page; once a day only.
	const context = { globalState: memento() };
	const disposable = registerUpdateCheck(context, log);
	reset();
	answer = 'Download';
	await commands.get('codexarix.checkForUpdates')();
	check('a newer release is said, and Download opens its page', messages.some(m => /Codexarix Code 1\.143\.0 is available \(you have 1\.142\.0\)/.test(m[1])) && opened[0] === 'https://github.com/RVarlekar/codexarix-code/releases/tag/v1.143.0', JSON.stringify({ messages, opened }));

	// The last check time is kept, for the once-a-day rule.
	check('the last check time is kept', typeof context.globalState.get('codexarix.updates.lastCheck') === 'number');

	reset();
	answer = 'Skip This Version';
	await commands.get('codexarix.checkForUpdates')();
	check('Skip This Version remembers the version', context.globalState.get('codexarix.updates.skipped') === '1.143.0', JSON.stringify([...context.globalState.map]));

	reset();
	release = { status: 200, body: { tag_name: 'v1.142.0', html_url: 'https://github.com/x' } };
	await commands.get('codexarix.checkForUpdates')();
	check('the same version says it is the latest (on a manual check)', messages.some(m => /1\.142\.0 is the latest version/.test(m[1])), JSON.stringify(messages));

	reset();
	release = { status: 404, body: {} };
	await commands.get('codexarix.checkForUpdates')();
	check('no release yet is said on a manual check, not thrown', messages.some(m => m[0] === 'warn' && /no release has been published yet/.test(m[1])), JSON.stringify(messages));

	reset();
	release = { status: 200, body: { tag_name: 'nightly', html_url: 'https://github.com/x' } };
	await commands.get('codexarix.checkForUpdates')();
	check('a tag that is not a version is not taken for one', messages.some(m => m[0] === 'warn' && /no version tag/.test(m[1])), JSON.stringify(messages));

	reset();
	release = { status: 200, body: { tag_name: 'v9.0.0', html_url: 'https://evil.example/download' } };
	answer = 'Download';
	await commands.get('codexarix.checkForUpdates')();
	check('a release page not on github.com is not opened (the releases list is)', opened[0] === 'https://github.com/RVarlekar/codexarix-code/releases', JSON.stringify(opened));

	reset();
	release = { throws: 'getaddrinfo ENOTFOUND api.github.com' };
	await commands.get('codexarix.checkForUpdates')();
	check('a network failure is said on a manual check', messages.some(m => m[0] === 'warn' && /ENOTFOUND/.test(m[1])), JSON.stringify(messages));

	reset();
	release = { status: 200, body: { tag_name: 'v1.143.0', html_url: 'https://github.com/RVarlekar/codexarix-code/releases/tag/v1.143.0' } };
	answer = 'Turn Off Update Checks';
	await commands.get('codexarix.checkForUpdates')();
	check('Turn Off Update Checks sets codexarix.ai.checkForUpdates to false', config['codexarix.ai'].checkForUpdates === false, JSON.stringify(config));
	disposable.dispose();

	// The automatic check (the start-up timer): once a day; a skipped version not said again; off by setting,
	// by update.mode "none", and in the browser.
	const timers = [];
	const realTimeout = global.setTimeout;
	const autoRun = async (ctx, setup = () => undefined) => {
		global.setTimeout = fn => { timers.push(fn); return 0; };
		const d = registerUpdateCheck(ctx, log);
		global.setTimeout = realTimeout;
		setup();
		reset();
		await timers.pop()();
		d.dispose();
	};
	release = { status: 200, body: { tag_name: 'v1.143.0', html_url: 'https://github.com/RVarlekar/codexarix-code/releases/tag/v1.143.0' } };
	config['codexarix.ai'].checkForUpdates = true;
	const fresh = { globalState: memento() };
	answer = undefined;
	await autoRun(fresh);
	const firstAuto = fetched === 1 && messages.some(m => /1\.143\.0 is available/.test(m[1]));
	await autoRun(fresh);
	const sameDay = fetched === 0 && messages.length === 0;
	const skipping = { globalState: memento() };
	skipping.globalState.map.set('codexarix.updates.skipped', '1.143.0');
	await autoRun(skipping);
	const skipped = fetched === 1 && messages.length === 0;
	await autoRun({ globalState: memento() }, () => { config.update.mode = 'none'; });
	const modeNone = fetched === 0;
	delete config.update.mode;
	await autoRun({ globalState: memento() }, () => { uiKind = 2; });
	const web = fetched === 0;
	uiKind = 1;
	await autoRun({ globalState: memento() }, () => { config['codexarix.ai'].checkForUpdates = false; });
	const off = fetched === 0;
	config['codexarix.ai'].checkForUpdates = true;
	release = { throws: 'offline' };
	const failing = { globalState: memento() };
	await autoRun(failing);
	const quietFailure = fetched === 1 && messages.length === 0 && failing.globalState.get('codexarix.updates.lastCheck') === undefined && typeof failing.globalState.get('codexarix.updates.lastTry') === 'number';
	await autoRun(failing);
	const notWithinTheHour = fetched === 0;
	failing.globalState.map.set('codexarix.updates.lastTry', Date.now() - 2 * 60 * 60 * 1000);
	release = { status: 200, body: { tag_name: 'v1.143.0', html_url: 'https://github.com/RVarlekar/codexarix-code/releases/tag/v1.143.0' } };
	await autoRun(failing);
	const retriedAfterAnHour = fetched === 1 && typeof failing.globalState.get('codexarix.updates.lastCheck') === 'number';
	check('the automatic check: once a day, a skipped version not said again, off by setting, update.mode none and in the browser, quiet on failure', firstAuto && sameDay && skipped && modeNone && web && off && quietFailure, JSON.stringify({ firstAuto, sameDay, skipped, modeNone, web, off, quietFailure }));
	check('a failed check does not count as the day check: tried again after an hour, not before', notWithinTheHour && retriedAfterAnHour, JSON.stringify({ notWithinTheHour, retriedAfterAnHour }));

	// First run: Ollama not running.
	const client = { running: false, models: [], isRunning: async () => client.running, listModels: async () => client.models };
	const wctx = { globalState: memento() };
	const w = registerWelcome(wctx, client, () => undefined);
	reset();
	answer = 'Download Ollama';
	await commands.get('codexarix.ai.setUp')();
	check('first run without Ollama offers to download it', messages.some(m => /runs on Ollama/.test(m[1]) && m[2].includes('Download Ollama')) && opened[0] === 'https://ollama.com/download', JSON.stringify({ messages, opened }));

	// Ollama running with only an embedding model: offers chat models; Ollama downloads the one picked (its API, no terminal).
	client.running = true;
	client.models = [{ name: 'nomic-embed-text', capabilities: ['embedding'] }];
	const pulled = [];
	client.pull = async (model, progress) => { pulled.push(model); progress('pulling manifest'); progress('downloading', 50, 100); progress('success'); client.models.push({ name: model, capabilities: ['completion'] }); };
	reset();
	answer = (m, items) => /no chat model/.test(m) ? items[1] : undefined;
	await commands.get('codexarix.ai.setUp')();
	check('with no chat model, the model picked is downloaded by Ollama with progress, not in a terminal', pulled[0] === 'gemma3:4b' && terminals.length === 0 && progressTitles.some(t => /Installing/.test(t)) && progressReports.some(r => /50%/.test(r.message ?? '')) && messages.some(m => /is installed/.test(m[1])), JSON.stringify({ pulled, progressTitles, progressReports, messages }));

	// A failed download is said, and set-up is not done.
	client.models = [{ name: 'nomic-embed-text', capabilities: ['embedding'] }];
	client.pull = async () => { throw new Error('Ollama 500: disk full'); };
	reset();
	answer = (m, items) => /no chat model/.test(m) ? items[0] : undefined;
	await commands.get('codexarix.ai.setUp')();
	check('a failed download is said and set-up is not marked done', messages.some(m => m[0] === 'error' && /disk full/.test(m[1])) && !wctx.globalState.get('codexarix.welcome.done'), JSON.stringify(messages));

	// A chat model but not the inline suggestion model: offers it, or turning suggestions off.
	client.models = [{ name: 'qwen3-coder:30b', capabilities: ['completion', 'tools'] }];
	client.pull = async (model, progress) => { pulled.push(model); progress('success'); client.models.push({ name: model, capabilities: ['completion', 'insert'] }); };
	reset();
	answer = (m, items) => /Inline suggestions/.test(m) ? items[0] : undefined;
	await commands.get('codexarix.ai.setUp')();
	check('the inline suggestion model is offered and installed, and set-up is done', pulled.includes('qwen2.5-coder:1.5b') && wctx.globalState.get('codexarix.welcome.done') === true, JSON.stringify({ pulled, messages }));

	// Ready: never shown again (automatic), and a manual run says so.
	reset();
	await commands.get('codexarix.ai.setUp')();
	check('with both models, set-up says it is ready', messages.some(m => /is ready/.test(m[1])), JSON.stringify(messages));
	// Follow-ups C4: the server's progress numbers are checked (over 100%, huge, strings, negative).
	client.models = [{ name: 'nomic-embed-text', capabilities: ['embedding'] }];
	client.pull = async (model, progress) => { progress('pulling a', 300, 100); progress('pulling b', 1e308, 1e308); progress('pulling c', '5', '10'); progress('pulling d', -5, 10); progress('success'); client.models.push({ name: model, capabilities: ['completion'] }); };
	reset();
	answer = (m, items) => /no chat model/.test(m) ? items[1] : undefined;
	await commands.get('codexarix.ai.setUp')();
	const percents = progressReports.map(r => /(\d+)%/.exec(r.message ?? '')?.[1]).filter(Boolean).map(Number);
	const increments = progressReports.reduce((sum, r) => sum + (r.increment ?? 0), 0);
	check('follow-up C4: progress stays within 0-100% whatever numbers the server sends', percents.length > 0 && percents.every(p => p >= 0 && p <= 100) && increments <= 100, JSON.stringify(progressReports));
	w.dispose();

	// Follow-ups C2: a stored time in the future counts as due (a clock that was ahead, then corrected).
	reset();
	const ahead = { globalState: memento() };
	ahead.globalState.map.set('codexarix.welcome.lastShown', Date.now() + 365 * 24 * 3600 * 1000);
	client.running = false;
	const wtimers = [];
	const realT = global.setTimeout;
	global.setTimeout = fn => { wtimers.push(fn); return 0; };
	const w2 = registerWelcome(ahead, client, () => undefined);
	global.setTimeout = realT;
	await wtimers.pop()();
	w2.dispose();
	const welcomeAhead = messages.some(m => /runs on Ollama/.test(m[1]));
	release = { status: 200, body: { tag_name: 'v1.143.0', html_url: 'https://github.com/RVarlekar/codexarix-code/releases/tag/v1.143.0' } };
	const future = { globalState: memento() };
	future.globalState.map.set('codexarix.updates.lastCheck', Date.now() + 365 * 24 * 3600 * 1000);
	future.globalState.map.set('codexarix.updates.lastTry', Date.now() + 30 * 24 * 3600 * 1000);
	await autoRun(future);
	check('follow-up C2: a time stored in the future does not silence the update check or the set-up', welcomeAhead && fetched === 1, JSON.stringify({ welcomeAhead, fetched }));

	// Follow-ups C3: the real OllamaClient.pull against a server whose last line has no newline.
	const server = http.createServer((req, res) => {
		res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
		res.write('{"status":"pulling manifest"}\n{"status":"pulling abc","completed":5,"total":10}\n');
		res.end('{"status":"success"}');
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	config['codexarix.ai'].endpoint = `http://127.0.0.1:${server.address().port}`;
	const steps = [];
	let pullError;
	try {
		await new OllamaClient().pull('gemma3:4b', s => steps.push(s), { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) });
	} catch (err) {
		pullError = err.message;
	}
	server.close();
	delete config['codexarix.ai'].endpoint;
	check('follow-up C3: a final success line without its newline is read', !pullError && steps.includes('success'), JSON.stringify({ pullError, steps }));

	console.log(results.join('\n'));
	console.log(`${results.filter(r => r.startsWith('PASS')).length}/${results.length} passed`);
	process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
