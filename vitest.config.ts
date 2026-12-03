import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './tests/global.ts', testTimeout: 30_000, hookTimeout: 60_000, fileParallelism: true,
    env: { NODE_ENV: 'test', BCRYPT_ROUNDS: '4', ENQUIRY_API_KEY: 'test-enquiry-key-0123456789abcdef', INITIAL_ADMIN_EMAIL: 'admin@test.local', INITIAL_ADMIN_PASSWORD: 'first-login-1', ENABLE_JOBS: 'false', JWT_SECRET: 'x'.repeat(40), SMTP_HOST: '', MAIL_FROM: '' },
  },
});
