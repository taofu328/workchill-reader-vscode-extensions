import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	// 只跑需要在 VS Code 宿主里执行的集成测试；
	// 纯逻辑单测在 test/unit 下，用 `npm run test:unit` 直接由 Node 执行。
	files: 'test/suite/**/*.test.js',
});
