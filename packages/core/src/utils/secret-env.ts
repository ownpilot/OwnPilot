/**
 * Which environment variables hold a secret. Whatever OwnPilot starts, such as
 * an MCP server, a coding agent or the code of a model, gets the environment
 * without them, plus the key that its own settings name.
 */

const IN_NAME = [
  'OWNPILOT_',
  'API_KEY',
  'APIKEY',
  'SECRET',
  'TOKEN',
  'PASSWORD',
  'PASSWD',
  'CREDENTIAL',
  'PRIVATE_KEY',
  'ACCESS_KEY',
  'OPENAI_',
  'ANTHROPIC_',
  'GOOGLE_',
  'GEMINI_',
  'AZURE_',
  'AWS_',
  'DEEPSEEK_',
  'GROQ_',
  'MISTRAL_',
  'COHERE_',
  'OPENROUTER_',
  'XAI_',
  'PERPLEXITY_',
  'SMTP_',
  'IMAP_',
  'DATABASE_',
  'DB_',
  'REDIS',
  'ENCRYPTION',
  'ADMIN_KEY',
];

/** Some providers name their key like CLARIFAI_PAT or ABLIT_KEY. PWD is the current folder. */
const AT_END = /_(KEY|PAT|PASS|PWD|DSN)$/;

/** An address with a login in it, such as postgres://user:password@host */
const LOGIN_IN_URL = /^[a-z][a-z\d+.-]*:\/\/[^/\s@]*:[^/\s@]+@/i;

export function isSecretEnv(name: string, value = ''): boolean {
  const upper = name.toUpperCase();
  if (IN_NAME.some((part) => upper.includes(part)) || AT_END.test(upper)) return true;
  // Without the login of its proxy, a program does not reach the network.
  return LOGIN_IN_URL.test(value) && !upper.endsWith('_PROXY');
}

/** The environment of this process without its secrets, for a program that it starts. */
export function envWithoutSecrets(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !isSecretEnv(name, value)) env[name] = value;
  }
  return env;
}
