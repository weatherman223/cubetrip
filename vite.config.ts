import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [tailwindcss(), sveltekit()],
	// Tests exercise failure paths on purpose, which floods the output with expected
	// error logs. Run with LOG_LEVEL=info to see them.
	test: { env: { LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent' } }
});
