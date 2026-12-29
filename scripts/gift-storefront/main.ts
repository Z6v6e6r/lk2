import { runStorefront } from './runtime.js';
void runStorefront().catch(() => {
  console.error('GIFT06_CLOSED');
  process.exit(1);
});
