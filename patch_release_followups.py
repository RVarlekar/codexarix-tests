import os
import sys
E = sys.argv[1]


def patch(name, pairs):
    p = os.path.join(E, name)
    s = open(p, encoding='utf-8', newline='').read()
    crlf = '\r\n' in s
    s = s.replace('\r\n', '\n')
    for a, b in pairs:
        assert s.count(a) == 1, (name, s.count(a), a[:120])
        s = s.replace(a, b)
    if crlf:
        s = s.replace('\n', '\r\n')
    open(p, 'w', encoding='utf-8', newline='').write(s)


# C1: the installer's own messages name Codexarix Code.
patch('build/win32/code.iss', [
    ("""'This User Installer is not meant to be run as an Administrator. If you would like to install VS Code for all users in this system, download the System Installer instead from https://code.visualstudio.com. Are you sure you want to continue?'""",
     """'This User Installer is not meant to be run as an Administrator: Codexarix Code would be installed for the administrator account only. Are you sure you want to continue?'"""),
])
patch('build/win32/i18n/messages.en.isl', [
    ("UpdatingVisualStudioCode=Updating Visual Studio Code...", "UpdatingVisualStudioCode=Updating Codexarix Code..."),
])

# C2: a stored time in the future (a clock that was ahead) counts as due, not as "checked a moment ago".
patch('extensions/codexarix-ai/src/updates.ts', [
    ("""	const now = Date.now();
	return now - context.globalState.get<number>(LAST_CHECK, 0) >= DAY - SLACK && now - context.globalState.get<number>(LAST_TRY, 0) >= HOUR - SLACK;""",
     """	return isDue(context.globalState.get<number>(LAST_CHECK, 0), DAY - SLACK) && isDue(context.globalState.get<number>(LAST_TRY, 0), HOUR - SLACK);"""),
    ("""interface Release {""", """/** Whether `wait` has passed since `time`; a time in the future (the clock was ahead, then corrected) counts as passed. */
export function isDue(time: number, wait: number): boolean {
	const since = Date.now() - time;
	return since < 0 || since >= wait;
}

interface Release {"""),
])
patch('extensions/codexarix-ai/src/welcome.ts', [
    ("""import { displayName, getConfig, OllamaClient } from './ollama';""", """import { displayName, getConfig, OllamaClient } from './ollama';
import { isDue } from './updates';"""),
    ("""			|| Date.now() - context.globalState.get<number>(LAST_SHOWN, 0) < DAY)) {""", """			|| !isDue(context.globalState.get<number>(LAST_SHOWN, 0), DAY))) {"""),
    # C4: the server's numbers are checked: whole numbers only, each layer at most its total, the percent within 0-100.
    ("""				if (completed !== undefined && total) {
					layers.set(status, { completed, total });""", """				if (Number.isFinite(completed) && Number.isFinite(total) && total! > 0 && completed! >= 0) {
					layers.set(status, { completed: Math.min(completed!, total!), total: total! });"""),
    ("""					const percent = Math.floor(done / all * 100);""", """					const percent = Number.isFinite(done / all) ? Math.min(100, Math.max(0, Math.floor(done / all * 100))) : 0;"""),
])

# C3: a last line without its newline is read too.
patch('extensions/codexarix-ai/src/ollama.ts', [
    ("""		let buffer = '';
		let succeeded = false;
		try {
			for await (const piece of response as AsyncIterable<string>) {
				buffer += piece;
				let newline: number;
				while ((newline = buffer.indexOf('\\n')) >= 0) {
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
		} catch (err) {""", """		let buffer = '';
		let succeeded = false;
		const read = (line: string) => {
			const step = JSON.parse(line) as { status?: string; completed?: number; total?: number; error?: string };
			if (step.error) {
				throw new OllamaError(step.error);
			}
			succeeded ||= step.status === 'success';
			progress(step.status ?? '', step.completed, step.total);
		};
		try {
			for await (const piece of response as AsyncIterable<string>) {
				buffer += piece;
				let newline: number;
				while ((newline = buffer.indexOf('\\n')) >= 0) {
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line) {
						read(line);
					}
				}
			}
			// The last line may come without its newline.
			if (buffer.trim()) {
				read(buffer.trim());
			}
		} catch (err) {"""),
])

# C5: the setting says what it needs.
patch('src/vs/workbench/contrib/extensions/browser/extensions.contribution.ts', [
    ("""				description: localize('extensions.verifySignature', "When enabled, extensions are verified to be signed before getting installed."),""",
     """				description: localize('extensions.verifySignature', "When enabled, extensions are verified to be signed before getting installed. Codexarix Code does not include the signature verifier (vsce-sign), so with this on, signed extensions cannot be installed."),"""),
])
print('patched')
