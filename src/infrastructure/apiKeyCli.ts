import { createApiKey } from './http/apiKeys.js';

const client = process.argv[2];
if (!client) {
  console.error('Usage: npm run keys:create -- <client>');
  process.exit(1);
}

try {
  const { key, entry } = createApiKey(client);
  console.log(`API key, shown only once. Give it to the client:\n  ${key}\n`);
  console.log(`Entry to add to API_KEYS on the server (comma-separated):\n  ${entry}`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
