import { readFile } from 'node:fs/promises';
import { parseConfig, type Config } from '@zeroscrap/eda/config';
export * from '@zeroscrap/eda/config';

export async function loadConfig(file?: string): Promise<Config> {
  const path = file ?? 'zeroscrap.yaml';
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (file === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT')
      return { options: {}, severityOverrides: {} };
    throw new Error(`${path}:1: 无法读取配置，${(error as Error).message}`, { cause: error });
  }
  return parseConfig(text, path);
}
