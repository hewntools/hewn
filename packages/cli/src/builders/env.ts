// SPDX-License-Identifier: AGPL-3.0-or-later
// What a builder's environment keeps from Hewn's own: shared by the runs (cli.ts), the intake and the builders' homes (sign-in.ts).

/**
 * What a builder's environment keeps: the basics, its own model settings (base URLs, model names), proxies and CAs.
 * Never a login (keys, tokens): Claude Code and Codex run on their sign-in, or on the key Hewn hands Claude Code
 * (Settings › AI › Runs on); and not the rest of yours, nor OpenCode's own config variables (the run gets its own).
 */
const BUILDER_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|TERM|LANG|TZ|TMPDIR|LC_\w+|(ANTHROPIC|CLAUDE|OPENAI|CODEX)_\w+|(HTTPS?|NO|ALL)_PROXY|(https?|no|all)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR))$/;
/** A login in the environment: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_AUTH_TOKEN`, `CODEX_API_KEY`... */
const LOGIN_ENV = /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?|HEADERS)$/;
/** The providers' keys OpenCode reads from the environment: its run only, no other builder's (its keys are its login). */
export const OPENCODE_PROVIDER_ENV = /^((ANTHROPIC|OPENAI|OPENROUTER|GEMINI|GOOGLE_GENERATIVE_AI|XAI|GROQ|MISTRAL|DEEPSEEK|OPENCODE)_API_KEY|OLLAMA_HOST)$/;
export const builderEnv = (env: NodeJS.ProcessEnv = process.env, also?: RegExp): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([k]) => (BUILDER_ENV.test(k) && !LOGIN_ENV.test(k)) || (also?.test(k) ?? false)));
