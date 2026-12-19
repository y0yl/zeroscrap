#!/usr/bin/env node
// 零废板命令行入口。源码是 TypeScript，由 Node.js 内置的类型剥离直接运行（Node ≥ 22.18）。
if (!process.features?.typescript) {
  console.error(
    `零废板需要 Node.js 22.18 或更高版本（内置 TypeScript 类型剥离）。当前版本：${process.version}`,
  );
  process.exit(4);
}

const { main } = await import('../src/main.ts');
process.exitCode = await main(process.argv.slice(2));
