/**
 * CLI helper for administrators to verify .env AI API key connectivity safely.
 * Prints ONLY status ("Connected" / "Not configured" / "Unavailable") — never secrets.
 */

import { loadEnvFile } from './envLoader.js';
import { createProviderManager } from './providerManager.js';

loadEnvFile(process.cwd());
const manager = createProviderManager();
const status = await manager.checkStatuses();

console.log(`Gemini: ${status.gemini}`);
console.log(`Groq: ${status.groq}`);
