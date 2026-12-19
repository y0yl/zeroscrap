import { describe, expect, it } from 'vitest';

import { locateEdaCli } from '@zeroscrap/eda';
import type { LocateDeps } from '@zeroscrap/eda';

function deps(files: string[], env: Record<string, string>, platform: NodeJS.Platform): LocateDeps {
  const set = new Set(files);
  return { env, platform, fileExists: (p) => set.has(p) };
}

describe('locateEdaCli', () => {
  it('Windows：从 PATH 找到 lceda-pro.exe（路径统一为正斜杠）', () => {
    const { found } = locateEdaCli(
      deps(
        ['C:/Program Files/lceda-pro/lceda-pro.exe'],
        { PATH: 'C:\\Windows;C:\\Program Files\\lceda-pro\\' },
        'win32',
      ),
    );
    expect(found).toEqual({
      executable: 'C:/Program Files/lceda-pro/lceda-pro.exe',
      command: 'lceda-pro',
      source: 'path',
    });
  });

  it('Windows：PATH 里没有时查默认安装位置', () => {
    const { found } = locateEdaCli(
      deps(
        ['D:/Apps/easyeda-pro/easyeda-pro.exe'],
        { PATH: 'C:\\Windows', ProgramFiles: 'D:\\Apps' },
        'win32',
      ),
    );
    expect(found).toMatchObject({ command: 'easyeda-pro', source: 'default-location' });
  });

  it('环境变量 ZS_EDA_CLI 优先', () => {
    const { found, candidates } = locateEdaCli(
      deps(
        ['C:/Program Files/lceda-pro/lceda-pro.exe', 'E:/eda/easyeda-pro.exe'],
        { PATH: 'C:\\Program Files\\lceda-pro', ZS_EDA_CLI: 'E:\\eda\\easyeda-pro.exe' },
        'win32',
      ),
    );
    expect(found).toMatchObject({ executable: 'E:/eda/easyeda-pro.exe', source: 'env' });
    expect(candidates).toHaveLength(2);
  });

  it('显式路径无效时不查询 PATH 或默认安装位置', () => {
    const checked: string[] = [];
    const result = locateEdaCli({
      env: { ZS_EDA_CLI: 'D:\\missing\\lceda-pro.exe', PATH: 'D:/bin' },
      platform: 'win32',
      fileExists: (path) => {
        checked.push(path);
        return (
          path === 'D:/bin/lceda-pro.exe' || path === 'C:/Program Files/lceda-pro/lceda-pro.exe'
        );
      },
    });
    expect(checked).toEqual(['D:/missing/lceda-pro.exe']);
    expect(result).toMatchObject({
      found: null,
      candidates: [],
      invalidPath: 'D:/missing/lceda-pro.exe',
    });
  });

  it('同时装了两个版本时优先国内版', () => {
    const { found, candidates } = locateEdaCli(
      deps(
        ['/usr/bin/easyeda-pro', '/opt/lceda-pro/lceda-pro'],
        { PATH: '/usr/bin:/opt/lceda-pro' },
        'linux',
      ),
    );
    expect(found?.executable).toBe('/opt/lceda-pro/lceda-pro');
    expect(candidates.map((c) => c.command).sort()).toEqual(['easyeda-pro', 'lceda-pro']);
  });

  it('都没有时返回 null', () => {
    expect(locateEdaCli(deps([], { PATH: '/usr/bin' }, 'linux')).found).toBeNull();
  });
});
