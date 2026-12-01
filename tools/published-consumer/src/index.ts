import { fileURLToPath } from 'node:url';

export { runConsumerCommand } from './consumer-command';

export const publishedTemplatesDirectory = fileURLToPath(
  new URL('../templates/', import.meta.url),
);
