// Runs a script that uses the app's own code, which plain `node` can't load because of `$lib`, Svelte and
// TypeScript. The script can be anywhere, so keep it out of src: npm run script -- /tmp/measure.ts [arguments]
// It can import `$lib/...`, or any file by its full path. process.argv.slice(2) has its arguments.
import { rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '..');
const [script, ...args] = process.argv.slice(2);
if (!script) {
	console.error('Usage: npm run script -- FILE [arguments]');
	process.exit(2);
}
const file = resolve(process.env.INIT_CWD ?? process.cwd(), script);
process.argv = [process.argv[0], file, ...args];
process.env.LOG_LEVEL ??= 'silent';

// Packages are looked for in the folders above a script, so for Vite its folder is inside the project.
const link = resolve(root, `.svelte-kit/script-${process.pid}`);
symlinkSync(dirname(file), link);
process.on('exit', () => rmSync(link, { force: true }));

const server = await createServer({
	root,
	configFile: resolve(root, 'vite.config.ts'),
	logLevel: 'error',
	appType: 'custom',
	optimizeDeps: { noDiscovery: true },
	server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } },
	resolve: { preserveSymlinks: true }
});
try {
	await server.ssrLoadModule(resolve(link, basename(file)));
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	await server.close();
}
