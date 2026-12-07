/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Codexarix. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/** Where Codexarix Code is released. Only this address is asked, with no identifiers (GitHub sees the request itself). */
const LATEST_RELEASE = 'https://api.github.com/repos/RVarlekar/codexarix-code/releases/latest';
const DAY = 24 * 60 * 60 * 1000;
const LAST_CHECK = 'codexarix.updates.lastCheck';
const LAST_TRY = 'codexarix.updates.lastTry';
const HOUR = 60 * 60 * 1000;
const SLACK = 5 * 60 * 1000;
const SKIPPED = 'codexarix.updates.skipped';

/**
 * Once a day, asks GitHub Releases for the latest Codexarix Code and says when it is newer than this one (release
 * tags are "v" and the version in package.json, which goes up for every release), with a
 * link to download it. Nothing is downloaded or installed by itself. Off with codexarix.ai.checkForUpdates, or
 * when updates are turned off for the editor (update.mode "none"), and in the browser (the server is updated
 * by whoever hosts it).
 */
export function registerUpdateCheck(context: vscode.ExtensionContext, log: vscode.LogOutputChannel): vscode.Disposable {
	const check = async (manual: boolean) => {
		if (!manual && !shouldCheck(context)) {
			return;
		}
		// The try is noted first (so windows opened together do not all ask); only an answer counts as the day's check.
		await context.globalState.update(LAST_TRY, Date.now());
		let latest: Release;
		try {
			latest = await latestRelease();
			await context.globalState.update(LAST_CHECK, Date.now());
		} catch (err) {
			log.info(`Update check: ${(err as Error).message}`);
			if (manual) {
				vscode.window.showWarningMessage(`Could not check for Codexarix Code updates: ${(err as Error).message}`);
			}
			return;
		}
		const current = vscode.version;
		if (compareVersions(latest.version, current) <= 0) {
			if (manual) {
				vscode.window.showInformationMessage(`Codexarix Code ${current} is the latest version.`);
			}
			return;
		}
		if (!manual && context.globalState.get<string>(SKIPPED) === latest.version) {
			return;
		}
		const choice = await vscode.window.showInformationMessage(
			`Codexarix Code ${latest.version} is available (you have ${current}).`, 'Download', 'Skip This Version', 'Turn Off Update Checks');
		if (choice === 'Download') {
			await vscode.env.openExternal(vscode.Uri.parse(latest.url));
		} else if (choice === 'Skip This Version') {
			await context.globalState.update(SKIPPED, latest.version);
		} else if (choice === 'Turn Off Update Checks') {
			await vscode.workspace.getConfiguration('codexarix.ai').update('checkForUpdates', false, vscode.ConfigurationTarget.Global);
		}
	};
	// A while after start-up, then every hour: a check is due once a day, or an hour after one that failed.
	const first = setTimeout(() => check(false), 30_000);
	const timer = setInterval(() => check(false), HOUR);
	return vscode.Disposable.from(
		{ dispose: () => { clearTimeout(first); clearInterval(timer); } },
		vscode.commands.registerCommand('codexarix.checkForUpdates', () => check(true)),
	);
}

function shouldCheck(context: vscode.ExtensionContext): boolean {
	if (vscode.env.uiKind === vscode.UIKind.Web) {
		return false;
	}
	if (!vscode.workspace.getConfiguration('codexarix.ai').get<boolean>('checkForUpdates', true)) {
		return false;
	}
	if (vscode.workspace.getConfiguration('update').get<string>('mode') === 'none') {
		return false;
	}
	// A few minutes' slack, so the hourly timer (which starts before the first check is noted) does not skip a tick.
	const now = Date.now();
	return now - context.globalState.get<number>(LAST_CHECK, 0) >= DAY - SLACK && now - context.globalState.get<number>(LAST_TRY, 0) >= HOUR - SLACK;
}

interface Release {
	readonly version: string;
	readonly url: string;
}

/** The latest published release (drafts and pre-releases are not "latest"). */
async function latestRelease(): Promise<Release> {
	const response = await fetch(LATEST_RELEASE, {
		headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Codexarix-Code' },
		signal: AbortSignal.timeout(15_000),
	});
	if (response.status === 404) {
		throw new Error('no release has been published yet');
	}
	if (!response.ok) {
		throw new Error(`GitHub answered ${response.status}`);
	}
	const body = await response.json() as { tag_name?: unknown; html_url?: unknown };
	const version = typeof body.tag_name === 'string' ? body.tag_name.replace(/^v/i, '') : '';
	const url = typeof body.html_url === 'string' && body.html_url.startsWith('https://github.com/') ? body.html_url : 'https://github.com/RVarlekar/codexarix-code/releases';
	if (!/^\d+\.\d+\.\d+/.test(version)) {
		throw new Error(`the latest release has no version tag (${String(body.tag_name)})`);
	}
	return { version, url };
}

/** Compares "major.minor.patch" versions (anything after the patch number is ignored). */
export function compareVersions(a: string, b: string): number {
	const parts = (v: string) => (/^(\d+)\.(\d+)\.(\d+)/.exec(v) ?? []).slice(1).map(Number);
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < 3; i++) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d) {
			return d;
		}
	}
	return 0;
}
