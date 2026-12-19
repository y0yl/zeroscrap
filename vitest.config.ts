import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // 较慢的 CI 机器上，文件模式首个用例可能超过 5 秒，超时后仍会输出并干扰下个用例的 JSON 解析。
    testTimeout: 30000,
  },
});
