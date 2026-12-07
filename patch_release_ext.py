import os
import sys
ext = sys.argv[1]


def patch(name, pairs):
    p = os.path.join(ext, name)
    s = open(p, encoding='utf-8').read()
    for a, b in pairs:
        assert s.count(a) == 1, (name, s.count(a), a[:120])
        s = s.replace(a, b)
    open(p, 'w', encoding='utf-8').write(s)


patch('src/extension.ts', [
    ("""import { registerTools } from './tools';
""", """import { registerTools } from './tools';
import { registerUpdateCheck } from './updates';
import { registerWelcome } from './welcome';
"""),
    ("""		...registerA2aCommands(),
""", """		...registerA2aCommands(),
		registerWelcome(context, client, () => status.update()),
		registerUpdateCheck(context, log),
"""),
])

patch('package.json', [
    ("""      {
        "command": "codexarix.ai.refreshModels",
        "title": "Refresh Models",
        "category": "Codexarix AI"
      },
""", """      {
        "command": "codexarix.ai.refreshModels",
        "title": "Refresh Models",
        "category": "Codexarix AI"
      },
      {
        "command": "codexarix.ai.setUp",
        "title": "Set Up Ollama and a Model",
        "category": "Codexarix AI"
      },
      {
        "command": "codexarix.checkForUpdates",
        "title": "Check for Updates",
        "category": "Codexarix"
      },
"""),
    ("""        "codexarix.ai.endpoint": {
          "type": "string",
          "default": "http://127.0.0.1:11434",
          "description": "Address of the local AI engine (Ollama) that runs Codexarix AI."
        },
""", """        "codexarix.ai.endpoint": {
          "type": "string",
          "default": "http://127.0.0.1:11434",
          "description": "Address of the local AI engine (Ollama) that runs Codexarix AI."
        },
        "codexarix.ai.checkForUpdates": {
          "type": "boolean",
          "default": true,
          "description": "Once a day, check GitHub Releases for a newer Codexarix Code and say so, with a link to download it. Nothing is installed by itself, and nothing about you is sent."
        },
"""),
])
print('patched')
