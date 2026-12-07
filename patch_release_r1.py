import json
import collections
import os
import sys
repo = sys.argv[1]


def patch(name, pairs):
    p = os.path.join(repo, name)
    s = open(p, encoding='utf-8', newline='').read()
    crlf = '\r\n' in s
    if crlf:
        s = s.replace('\r\n', '\n')
    for a, b in pairs:
        assert s.count(a) == 1, (name, s.count(a), a[:140])
        s = s.replace(a, b)
    if crlf:
        s = s.replace('\n', '\r\n')
    open(p, 'w', encoding='utf-8', newline='').write(s)


# R5, R7: a model is installed through Ollama's own API (no PATH, no terminal, works for a remote engine too).
patch('extensions/codexarix-ai/src/ollama.ts', [
    ("""	/** Fill-in-the-middle completion; Ollama applies the model's FIM template when `suffix` is set. */""",
     """	/** Downloads a model into Ollama (POST /api/pull), reporting each step; cancellation stops it. */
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

	/** Fill-in-the-middle completion; Ollama applies the model's FIM template when `suffix` is set. */"""),
])
open(os.path.join(repo, 'extensions/codexarix-ai/src/ollama.ts'), encoding='utf-8').read()
print('ollama.ts patched')
