import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileMemoryStore } from './storage/fileStore.js';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const dataDir = process.env.RPS_DATA_DIR || path.join(rootDir, 'data');
const port = Number(process.env.PORT || 3001);

async function main() {
  const store = new FileMemoryStore(dataDir);
  await store.init();

  const app = createApp(store);
  app.listen(port, '127.0.0.1', () => {
    console.log(`[RPS Server] Online em http://localhost:${port}`);
    console.log(`[RPS Server] Memória em disco: ${store.dataDir}`);
  });
}

main().catch((err) => {
  console.error('[RPS Server] Falha ao iniciar:', err);
  process.exit(1);
});
