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


# R10: a check that fails does not count as the day's check; tries are at least an hour apart.
patch('extensions/codexarix-ai/src/updates.ts', [
    ("""const LAST_CHECK = 'codexarix.updates.lastCheck';
""", """const LAST_CHECK = 'codexarix.updates.lastCheck';
const LAST_TRY = 'codexarix.updates.lastTry';
const HOUR = 60 * 60 * 1000;
"""),
    ("""/** Where Codexarix Code is released. Only this address is asked; nothing about the user is sent. */""",
     """/** Where Codexarix Code is released. Only this address is asked, with no identifiers (GitHub sees the request itself). */"""),
    ("""		await context.globalState.update(LAST_CHECK, Date.now());
		let latest: Release;
		try {
			latest = await latestRelease();
		} catch (err) {""", """		// The try is noted first (so windows opened together do not all ask); only an answer counts as the day's check.
		await context.globalState.update(LAST_TRY, Date.now());
		let latest: Release;
		try {
			latest = await latestRelease();
			await context.globalState.update(LAST_CHECK, Date.now());
		} catch (err) {"""),
    ("""	return Date.now() - context.globalState.get<number>(LAST_CHECK, 0) >= DAY;""",
     """	const now = Date.now();
	return now - context.globalState.get<number>(LAST_CHECK, 0) >= DAY && now - context.globalState.get<number>(LAST_TRY, 0) >= HOUR;"""),
    (""" * Once a day, asks GitHub Releases for the latest Codexarix Code and says when it is newer than this one, with a""",
     """ * Once a day, asks GitHub Releases for the latest Codexarix Code and says when it is newer than this one (release
 * tags are "v" and the version in package.json, which goes up for every release), with a"""),
])

# R13: settings wording.
patch('extensions/codexarix-ai/package.json', [
    ('"description": "Once a day, check GitHub Releases for a newer Codexarix Code and say so, with a link to download it. Nothing is installed by itself, and nothing about you is sent."',
     '"description": "Once a day, check GitHub Releases for a newer Codexarix Code and say so, with a link to download it. Nothing is installed by itself; the request carries no identifiers (GitHub sees only the request itself)."'),
])

# R2: no releaseNotesUrl (it turns on VS Code's release notes); R8: Open VSX's list of malicious and deprecated extensions.
p = os.path.join(repo, 'product.json')
raw = open(p, encoding='utf-8').read()
d = json.loads(raw, object_pairs_hook=collections.OrderedDict)
del d['releaseNotesUrl']
d['extensionsGallery']['controlUrl'] = 'https://raw.githubusercontent.com/EclipseFdn/publish-extensions/refs/heads/master/extension-control/extensions.json'
open(p, 'w', encoding='utf-8', newline='\n').write(json.dumps(d, indent='\t', ensure_ascii=False) + '\n')

# R1: Open VSX extensions are not signed with Microsoft's marketplace signature, and vsce-sign is not shipped:
# the repository is said to sign all extensions only when it is Microsoft's marketplace, and verification is
# off by default (as in VSCodium).
patch('src/vs/platform/extensionManagement/common/extensionGalleryManifestService.ts', [
    ("""				signing: {
					allPublicRepositorySigned: true,
				}""", """				signing: {
					// Codexarix: only Microsoft's marketplace signs every extension (Open VSX's signatures need vsce-sign, not shipped).
					allPublicRepositorySigned: /^https:\\/\\/marketplace\\.visualstudio\\.com\\//i.test(extensionsGallery.serviceUrl),
				}"""),
])
patch('src/vs/workbench/contrib/extensions/browser/extensions.contribution.ts', [
    ("""				description: localize('extensions.verifySignature', "When enabled, extensions are verified to be signed before getting installed."),
				default: true,""", """				description: localize('extensions.verifySignature', "When enabled, extensions are verified to be signed before getting installed."),
				// Codexarix: off by default, as in VSCodium: Open VSX signatures cannot be verified without vsce-sign, which is not shipped.
				default: false,"""),
])

# R4: the installer is Codexarix's, not Microsoft's, and named as the README says.
patch('build/win32/code.iss', [
    ("""AppPublisher=Microsoft Corporation
AppPublisherURL=https://code.visualstudio.com/
AppSupportURL=https://code.visualstudio.com/
AppUpdatesURL=https://code.visualstudio.com/""", """AppPublisher=Codexarix
AppPublisherURL=https://github.com/RVarlekar/codexarix-code
AppSupportURL=https://github.com/RVarlekar/codexarix-code/issues
AppUpdatesURL=https://github.com/RVarlekar/codexarix-code/releases"""),
    ("""OutputBaseFilename=VSCodeSetup
""", """#if "user" == InstallTarget
OutputBaseFilename=CodexarixCodeUserSetup-{#Arch}-{#Version}
#else
OutputBaseFilename=CodexarixCodeSetup-{#Arch}-{#Version}
#endif
"""),
])
print('patched')
