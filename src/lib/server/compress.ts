import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const gzipAsync = promisify(gzip);

/** Below this, a response fits in one network packet either way. */
const MIN_BYTES = 1024;

function acceptsGzip(request: Request): boolean {
	const encodings = request.headers.get('accept-encoding') ?? '';
	return encodings.split(',').some((part) => {
		const [name, ...params] = part.split(';').map((p) => p.trim().toLowerCase());
		return name === 'gzip' && !params.some((p) => /^q=0(\.0*)?$/.test(p));
	});
}

/**
 * Gzip a JSON response. adapter-node only compresses static files, so API
 * responses would otherwise go out at full size. Proxies leave a response alone
 * once it has a Content-Encoding, so this never compresses twice.
 */
export async function compressJson(request: Request, response: Response): Promise<Response> {
	const type = response.headers.get('content-type') ?? '';
	if (!response.body || !type.startsWith('application/json')) return response;
	if (response.headers.has('content-encoding')) return response;

	// Set even when sending it uncompressed, so that a shared cache doesn't give one
	// client's version to another.
	response.headers.append('Vary', 'Accept-Encoding');
	const length = response.headers.get('content-length');
	if (!acceptsGzip(request) || (length !== null && Number(length) < MIN_BYTES)) return response;

	const compressed = await gzipAsync(await response.arrayBuffer());
	const headers = new Headers(response.headers);
	headers.set('Content-Encoding', 'gzip');
	headers.set('Content-Length', String(compressed.byteLength));
	return new Response(new Uint8Array(compressed), { status: response.status, headers });
}
