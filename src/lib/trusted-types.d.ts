// What of Trusted Types the app calls, which lib.dom does not declare: missing where the browser has none (read it
// through globalThis). The URL a policy makes is a TrustedScriptURL, which Worker and register() take where their
// types say string
declare var trustedTypes: { createPolicy(name: string, rules: { createScriptURL(u: string): string }): { createScriptURL(u: string): string } } | undefined;
