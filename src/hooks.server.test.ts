import { describe, it, expect } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { json } from '@sveltejs/kit';
import { handle } from './hooks.server';

const big = { text: 'flight '.repeat(1000) };

async function respond(
	response: Response,
	{ path = '/api/flights', acceptEncoding = 'gzip, deflate, br' as string | null } = {}
) {
	const url = new URL(`http://localhost${path}`);
	const headers = acceptEncoding ? { 'accept-encoding': acceptEncoding } : undefined;
	const event = { url, request: new Request(url, { headers }), locals: {} };

	return handle({ event, resolve: async () => response } as any);
}

describe('API response compression', () => {
	it('gzips JSON and keeps the status and other headers', async () => {
		const res = await respond(json(big, { status: 503, headers: { 'Retry-After': '2' } }));
		expect(res.headers.get('content-encoding')).toBe('gzip');
		expect(res.headers.get('vary')).toBe('Accept-Encoding');
		expect(res.headers.get('content-type')).toBe('application/json');
		expect(res.status).toBe(503);
		expect(res.headers.get('retry-after')).toBe('2');
		expect(res.headers.get('x-request-id')).toBeTruthy();

		const sent = Buffer.from(await res.arrayBuffer());
		expect(res.headers.get('content-length')).toBe(String(sent.length));
		expect(sent.length).toBeLessThan(JSON.stringify(big).length / 10);
		expect(JSON.parse(gunzipSync(sent).toString())).toEqual(big);
	});

	it.each([
		['the client does not accept it', null],
		['the client refuses it', 'br, gzip;q=0'],
		['the client only accepts other encodings', 'br, x-gzip']
	])('sends JSON as is when %s, but still varies on it', async (_, acceptEncoding) => {
		const res = await respond(json(big), { acceptEncoding });
		expect(res.headers.has('content-encoding')).toBe(false);
		expect(res.headers.get('vary')).toBe('Accept-Encoding');
		expect(await res.json()).toEqual(big);
	});

	it('leaves small responses alone', async () => {
		const res = await respond(json({ status: 'ok' }));
		expect(res.headers.has('content-encoding')).toBe(false);
		expect(await res.json()).toEqual({ status: 'ok' });
	});

	it('never compresses twice', async () => {
		const res = await respond(json(big, { headers: { 'Content-Encoding': 'br' } }));
		expect(res.headers.get('content-encoding')).toBe('br');
		expect(await res.json()).toEqual(big);
	});

	it('adds to an existing Vary header', async () => {
		const res = await respond(json(big, { headers: { Vary: 'Origin' } }));
		expect(res.headers.get('vary')).toBe('Origin, Accept-Encoding');
	});

	it('leaves pages and static files alone', async () => {
		const html = '<p>hi</p>'.repeat(500);
		for (const path of ['/', '/_app/immutable/app.js']) {
			const res = await respond(new Response(html, { headers: { 'content-type': 'text/html' } }), {
				path
			});
			expect(res.headers.has('content-encoding')).toBe(false);
			expect(res.headers.has('vary')).toBe(false);
			expect(await res.text()).toBe(html);
		}
	});
});
