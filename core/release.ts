// The release number, in one place for the command-line side: the command (`modelmancer version`),
// the counts the command line shares (adapters/share.ts) and its daily version check
// (adapters/versioncheck.ts). It must equal .claude-plugin/plugin.json and hooks/register.ts VERSION;
// adapters/selftest.mjs fails when they differ.
export const RELEASE = '0.5.10'
