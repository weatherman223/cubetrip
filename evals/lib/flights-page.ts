/** A Google Flights results page with this many made-up flights, in the shape response-parser.ts reads. */
export function flightsPage(count: number) {
	const codes = ['UA', 'DL', 'AA', 'AS', 'WN'];
	const flights = Array.from({ length: count }, (_, i) => {
		const segment: unknown[] = [];
		segment[3] = 'DEN';
		segment[6] = 'ORD';
		segment[8] = [6 + (i % 14), (i * 7) % 60];
		segment[10] = [9 + (i % 14), (i * 11) % 60];
		segment[11] = 150 + (i % 40);
		segment[20] = [2027, 3, 5];
		segment[21] = [2027, 3, 5];
		const details: unknown[] = [];
		details[1] = [codes[i % codes.length]];
		details[2] = [segment];
		details[5] = `Seat pitch ${29 + (i % 4)} in, terminal ]${i % 3}`;
		return [details, [[null, 120 + ((i * 37) % 400)]]];
	});
	const payload: unknown[] = [];
	payload[2] = [flights.slice(0, 6)];
	payload[3] = [flights.slice(6)];
	payload[7] = [null, [null, codes.map((code) => [code, `${code} Airlines`])]];
	// Real pages carry about a megabyte of other script around the part we read.
	const filler = `<script>/* ${'x'.repeat(900_000)} */</script>`;
	return `<html><body>${filler}<script class="ds:1">AF_initDataCallback({key: 'ds:1', hash: '2', data:${JSON.stringify(payload)}, sideChannel: {}});</script></body></html>`;
}
