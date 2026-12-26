<script lang="ts">
	import 'leaflet/dist/leaflet.css';
	import type * as Leaflet from 'leaflet';
	import type { BBox } from 'geojson';
	import Supercluster, { type ClusterFeature, type PointFeature } from 'supercluster';
	import type { EnrichedCompetition } from '$lib/server/wca/types';
	import type { Airport, CompFlightData } from '$lib/types';
	import { formatMoney } from '$lib/utils/currency';
	import { getRegistrationStatus } from '$lib/utils/enrich-wcif';
	import { getStatusHex } from '$lib/utils/status-display';
	import { onScreen } from '$lib/utils/on-screen';
	import { browser } from '$app/environment';

	const CLUSTER_RADIUS = 50;
	const CLUSTER_MAX_ZOOM = 14;

	interface CompPointProps {
		cluster?: false;
		comp: EnrichedCompetition;
		isOpen: boolean;
		hasWaitlist: boolean;
		isDriveable: boolean;
		hasFlight: boolean;
	}

	interface ClusterAggregateProps {
		openCount: number;
		waitlistCount: number;
		driveableCount: number;
		flightCount: number;
	}

	type ClusterOrPoint = ClusterFeature<ClusterAggregateProps> | PointFeature<CompPointProps>;

	let {
		competitions,
		distances = new Map(),
		driveableRadius = 300,
		unit = 'miles',
		flights = new Map(),
		homeLatitude = null,
		homeLongitude = null,
		additionalHomeAirports = [],
		onInspect,
		bookmarkedIds,
		onToggleBookmark,
		currency = 'USD'
	}: {
		competitions: EnrichedCompetition[];
		distances?: Map<string, number>;
		driveableRadius?: number;
		unit?: string;
		flights?: Map<string, CompFlightData>;
		homeLatitude?: number | null;
		homeLongitude?: number | null;
		additionalHomeAirports?: Airport[];
		onInspect?: (compId: string) => void;
		bookmarkedIds?: Set<string>;
		onToggleBookmark?: (comp: EnrichedCompetition) => void;
		currency?: string;
	} = $props();

	let colorMode = $state<'status' | 'travel'>('status');

	let mapContainer: HTMLDivElement | undefined;
	let mapInstance: Leaflet.Map | undefined;
	let markersLayer: Leaflet.LayerGroup | undefined;
	let homeMarkers: Leaflet.Marker[] = [];
	let radiusCircles: Leaflet.Circle[] = [];

	let superclusterIndex: Supercluster<CompPointProps, ClusterAggregateProps> | undefined;
	let compLookup: Record<string, EnrichedCompetition> = Object.create(null);
	let activeMarkers: Record<string, Leaflet.Marker> = Object.create(null);
	let activeCleanups: Record<string, () => void> = Object.create(null);
	let lastBoundsKey = '';

	// Dynamic import to avoid SSR issues
	type LeafletModule = typeof import('leaflet');
	let L: LeafletModule | undefined;

	$effect(() => {
		if (!browser || !mapContainer) return;

		let cancelled = false;
		let mountedMap: Leaflet.Map | undefined;

		const handleViewChange = () => {
			renderClusters();
		};

		(async () => {
			const leaflet = await import('leaflet');
			if (cancelled) return;
			L = leaflet.default;

			if (mapInstance) {
				mapInstance.remove();
			}

			mountedMap = L.map(mapContainer).setView([20, 0], 2);
			mapInstance = mountedMap;

			L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
				attribution: '&copy; OpenStreetMap contributors',
				maxZoom: 18
			}).addTo(mountedMap);

			markersLayer = L.layerGroup().addTo(mountedMap);
			mountedMap.on('moveend', handleViewChange);
			mountedMap.on('zoomend', handleViewChange);

			syncHomeLayers();
			rebuildClusterIndex(true);
		})();

		return () => {
			cancelled = true;
			clearActiveClusterMarkers();
			clearHomeLayers();
			if (mountedMap) {
				mountedMap.off('moveend', handleViewChange);
				mountedMap.off('zoomend', handleViewChange);
				mountedMap.remove();
			}
			if (mapInstance === mountedMap) {
				mapInstance = undefined;
			}
			markersLayer = undefined;
			superclusterIndex = undefined;
			lastBoundsKey = '';
			onScreen.clear();
		};
	});

	// Rebuild cluster index & home layers when data/mode changes
	$effect(() => {
		void [
			competitions,
			distances,
			flights,
			homeLatitude,
			homeLongitude,
			additionalHomeAirports,
			driveableRadius,
			unit,
			colorMode,
			currency,
			Boolean(onInspect),
			Boolean(onToggleBookmark)
		];

		if (mapInstance && L && markersLayer) {
			syncHomeLayers();
			rebuildClusterIndex(false);
		}
	});

	// Sync bookmark button state in any open popup without recreating markers
	$effect(() => {
		void bookmarkedIds?.size;
		if (mapContainer) {
			syncBookmarkButtonsInElement(mapContainer);
		}
	});

	/** Create an SVG marker icon with a distinct shape per status/category. */
	function markerSvg(color: string, shape: 'circle' | 'diamond' | 'square' | 'x' | 'ring'): string {
		const s = 20; // viewBox size
		switch (shape) {
			case 'circle':
				return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><circle cx="10" cy="10" r="7" fill="${color}" stroke="#fff" stroke-width="1.5"/></svg>`;
			case 'diamond':
				return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><polygon points="10,2 18,10 10,18 2,10" fill="${color}" stroke="#fff" stroke-width="1.5"/></svg>`;
			case 'square':
				return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><rect x="3" y="3" width="14" height="14" rx="2" fill="${color}" stroke="#fff" stroke-width="1.5"/></svg>`;
			case 'x':
				return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><line x1="4" y1="4" x2="16" y2="16" stroke="${color}" stroke-width="3.5" stroke-linecap="round"/><line x1="16" y1="4" x2="4" y2="16" stroke="${color}" stroke-width="3.5" stroke-linecap="round"/></svg>`;
			case 'ring':
				return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><circle cx="10" cy="10" r="7" fill="none" stroke="${color}" stroke-width="3" stroke-dasharray="3 2"/></svg>`;
		}
	}

	type MarkerShape = 'circle' | 'diamond' | 'square' | 'x' | 'ring';

	/** Map registration status to a distinct shape. */
	function statusShape(status: string | undefined, isCancelled: boolean): MarkerShape {
		if (isCancelled) return 'x';
		switch (status) {
			case 'open':
			case 'on-the-spot':
				return 'circle';
			case 'waitlist':
				return 'diamond';
			case 'not-open-yet':
				return 'ring';
			case 'closed':
				return 'square';
			default:
				return 'ring'; // unknown
		}
	}

	/** Map travel category to a distinct shape. */
	function travelShape(isDriveable: boolean, hasFlight: boolean): MarkerShape {
		if (isDriveable) return 'circle';
		if (hasFlight) return 'diamond';
		return 'ring'; // no data
	}

	function esc(s: string): string {
		return s
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#39;');
	}

	function safeHttpsUrl(url: string | undefined | null): string {
		return url && url.startsWith('https://') ? esc(url) : '#';
	}

	function isClusterFeature(
		feature: ClusterOrPoint
	): feature is ClusterFeature<ClusterAggregateProps> {
		return Boolean(
			feature.properties && 'cluster' in feature.properties && feature.properties.cluster
		);
	}

	function bookmarkBtnStyle(saved: boolean, compact: boolean): string {
		const pad = compact ? '2px 7px' : '4px 9px';
		const size = compact ? '9px' : '10px';
		if (saved) {
			return `background:#f59e0b;color:#0f172a;border:1px solid #d97706;border-radius:6px;padding:${pad};font-family:'JetBrains Mono',ui-monospace,monospace;font-size:${size};font-weight:700;letter-spacing:0.04em;cursor:pointer`;
		}
		return `background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;border-radius:6px;padding:${pad};font-family:'JetBrains Mono',ui-monospace,monospace;font-size:${size};font-weight:700;letter-spacing:0.04em;cursor:pointer`;
	}

	function applyBookmarkButtonState(btn: HTMLButtonElement, saved: boolean): void {
		const compact = btn.dataset.compact === '1';
		btn.textContent = saved ? '★ SAVED' : '★ SAVE';
		btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
		btn.setAttribute('style', bookmarkBtnStyle(saved, compact));
	}

	function syncBookmarkButtonsInElement(root: HTMLElement): void {
		const buttons = root.querySelectorAll<HTMLButtonElement>('button[data-action="bookmark"]');
		for (const btn of buttons) {
			const compId = btn.dataset.compId;
			if (!compId) continue;
			applyBookmarkButtonState(btn, bookmarkedIds?.has(compId) ?? false);
		}
	}

	function buildActionButtonsHtml(comp: EnrichedCompetition, compact = false): string {
		const parts: string[] = [];
		const pad = compact ? '2px 7px' : '4px 9px';
		const size = compact ? '9px' : '10px';

		if (onInspect) {
			parts.push(
				`<button type="button" data-action="inspect" data-comp-id="${esc(comp.id)}" style="background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:${pad};font-family:'JetBrains Mono',ui-monospace,monospace;font-size:${size};font-weight:700;letter-spacing:0.04em;cursor:pointer">FLIGHTS &amp; SCHEDULE</button>`
			);
		}

		if (onToggleBookmark) {
			const isSaved = bookmarkedIds?.has(comp.id) ?? false;
			parts.push(
				`<button type="button" data-action="bookmark" data-comp-id="${esc(comp.id)}" data-compact="${compact ? '1' : '0'}" aria-pressed="${isSaved ? 'true' : 'false'}" style="${bookmarkBtnStyle(isSaved, compact)}">${isSaved ? '★ SAVED' : '★ SAVE'}</button>`
			);
		}

		return parts.join('');
	}

	function getTravelLabel(comp: EnrichedCompetition): string {
		const dist = distances.get(comp.id) ?? null;
		const isDriveable = dist !== null && dist <= driveableRadius;
		const flightData = flights.get(comp.id);
		const price = flightData?.primary?.flight.price;
		const distLabel = dist !== null ? `${Math.round(dist)} ${unit}` : '';

		if (isDriveable) return `🚗 ${distLabel}`;
		if (price !== undefined && price !== null) return `✈ ${formatMoney(price, currency)}`;
		if (distLabel) return `✈ ${distLabel}`;
		return '';
	}

	function buildSinglePopupHtml(comp: EnrichedCompetition): string {
		const travelInfo = getTravelLabel(comp);
		const { label: statusLabel, deep: badgeColor } = getStatusHex(
			getRegistrationStatus(comp),
			comp.cancelled_at !== null,
			comp.registrationAnswer ? undefined : comp.wcif?.staleFrom
		);
		const safeUrl = safeHttpsUrl(comp.url);
		const actionButtons = buildActionButtonsHtml(comp, false);

		return `
			<div style="font-family:'JetBrains Mono',ui-monospace,monospace;min-width:190px">
				<div style="font-size:13px;font-weight:bold;margin-bottom:4px;color:#0f172a">${esc(comp.name)}</div>
				<div style="font-size:11px;color:#64748b;margin-bottom:6px">${esc(comp.city)} · ${esc(comp.date_range)}</div>
				<span style="display:inline-block;background:${esc(badgeColor)};color:white;font-size:9px;padding:1px 6px;border-radius:9px;letter-spacing:0.05em;text-transform:uppercase;margin-bottom:6px">${esc(statusLabel)}</span>
				${travelInfo ? `<div style="font-size:12px;font-weight:bold;color:#d97706;margin-top:2px">${esc(travelInfo)}</div>` : ''}
				${actionButtons ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${actionButtons}</div>` : ''}
				<div style="margin-top:7px">
					<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="font-size:10px;color:#0284c7;text-decoration:none;font-weight:600">WCA PAGE ↗</a>
				</div>
			</div>
		`;
	}

	function buildClusterPopupHtml(leaves: PointFeature<CompPointProps>[]): string {
		const sorted = [...leaves].sort((a, b) => {
			const dateCmp = a.properties.comp.start_date.localeCompare(b.properties.comp.start_date);
			return dateCmp !== 0 ? dateCmp : a.properties.comp.name.localeCompare(b.properties.comp.name);
		});

		const rows = sorted
			.map(({ properties: { comp } }) => {
				const travelInfo = getTravelLabel(comp);
				const { label: statusLabel, deep: badgeColor } = getStatusHex(
					getRegistrationStatus(comp),
					comp.cancelled_at !== null,
					comp.registrationAnswer ? undefined : comp.wcif?.staleFrom
				);
				const safeUrl = safeHttpsUrl(comp.url);
				const actionButtons = buildActionButtonsHtml(comp, true);

				return `
					<div style="border-top:1px solid #e2e8f0;padding-top:7px">
						<div style="font-size:11px;font-weight:700;color:#0f172a;line-height:1.25">${esc(comp.name)}</div>
						<div style="font-size:10px;color:#64748b;margin:2px 0 4px">${esc(comp.city)} · ${esc(comp.date_range)}</div>
						<div style="display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin-bottom:5px">
							<span style="display:inline-block;background:${esc(badgeColor)};color:white;font-size:8px;padding:1px 5px;border-radius:9px;letter-spacing:0.05em;text-transform:uppercase">${esc(statusLabel)}</span>
							${travelInfo ? `<span style="font-size:10px;font-weight:700;color:#d97706">${esc(travelInfo)}</span>` : ''}
						</div>
						<div style="display:flex;align-items:center;flex-wrap:wrap;gap:5px">
							${actionButtons}
							<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="font-size:9px;color:#0284c7;text-decoration:none;font-weight:600;margin-left:auto">WCA ↗</a>
						</div>
					</div>
				`;
			})
			.join('');

		return `
			<div style="font-family:'JetBrains Mono',ui-monospace,monospace;min-width:220px;max-width:280px">
				<div style="font-size:10px;font-weight:700;letter-spacing:0.06em;color:#475569;text-transform:uppercase;margin-bottom:6px">${leaves.length} COMPETITIONS HERE</div>
				<div style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:7px;padding-right:2px">
					${rows}
				</div>
			</div>
		`;
	}

	function clusterIconSpec(
		pointCount: number,
		abbreviated: string | number,
		props: ClusterAggregateProps
	): { html: string; size: number } {
		const size = pointCount >= 100 ? 44 : pointCount >= 10 ? 38 : 32;

		let accentColor: string;
		let hasPositiveHighlight = false;
		if (colorMode === 'status') {
			if (props.openCount > 0) {
				accentColor = '#22c55e';
				hasPositiveHighlight = true;
			} else if (props.waitlistCount > 0) {
				accentColor = '#f59e0b';
			} else {
				accentColor = '#38bdf8';
			}
		} else {
			if (props.driveableCount > 0) {
				accentColor = '#22c55e';
				hasPositiveHighlight = true;
			} else if (props.flightCount > 0) {
				accentColor = '#38bdf8';
			} else {
				accentColor = '#94a3b8';
			}
		}

		const shadow = hasPositiveHighlight
			? '0 0 0 3px rgba(34,197,94,0.28), 0 3px 10px rgba(15,23,42,0.5)'
			: '0 3px 10px rgba(15,23,42,0.45)';
		const dotHtml = hasPositiveHighlight
			? '<span style="position:absolute;top:-2px;right:-2px;width:9px;height:9px;border-radius:9999px;background:#22c55e;border:1.5px solid #0f172a"></span>'
			: '';

		const html = `<div style="position:relative;width:${size}px;height:${size}px;border-radius:9999px;background:linear-gradient(145deg,#1e293b,#0f172a);border:2.5px solid ${accentColor};color:#f8fafc;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:${size >= 44 ? 12 : 11}px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:${shadow};letter-spacing:-0.02em;cursor:pointer">${esc(String(abbreviated))}${dotHtml}</div>`;

		return { html, size };
	}

	function attachPopupHandlers(marker: Leaflet.Marker): () => void {
		let cleanupDomListener: (() => void) | null = null;

		const onPopupOpen = (e: Leaflet.PopupEvent) => {
			cleanupDomListener?.();
			cleanupDomListener = null;

			const el = e.popup.getElement();
			if (!el) return;

			syncBookmarkButtonsInElement(el);

			const onClick = (ev: MouseEvent) => {
				const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(
					'button[data-action]'
				);
				if (!btn) return;
				const action = btn.dataset.action;
				const compId = btn.dataset.compId;
				if (!compId) return;

				if (action === 'inspect') {
					onInspect?.(compId);
				} else if (action === 'bookmark') {
					const comp = compLookup[compId];
					if (comp) {
						const wasSaved = bookmarkedIds?.has(compId) ?? false;
						onToggleBookmark?.(comp);
						const nextSaved = bookmarkedIds ? bookmarkedIds.has(compId) : !wasSaved;
						applyBookmarkButtonState(btn, nextSaved);
					}
				}
			};

			el.addEventListener('click', onClick);
			cleanupDomListener = () => {
				el.removeEventListener('click', onClick);
			};
		};

		const onPopupClose = () => {
			cleanupDomListener?.();
			cleanupDomListener = null;
		};

		marker.on('popupopen', onPopupOpen);
		marker.on('popupclose', onPopupClose);

		return () => {
			cleanupDomListener?.();
			cleanupDomListener = null;
			marker.off('popupopen', onPopupOpen);
			marker.off('popupclose', onPopupClose);
			marker.off('click');
		};
	}

	function clearHomeLayers(): void {
		for (const m of homeMarkers) m.remove();
		homeMarkers = [];
		for (const c of radiusCircles) c.remove();
		radiusCircles = [];
	}

	function clearActiveClusterMarkers(): void {
		for (const cleanup of Object.values(activeCleanups)) {
			cleanup();
		}
		activeCleanups = Object.create(null);
		activeMarkers = Object.create(null);
		markersLayer?.clearLayers();
	}

	function getHomes(): Array<{ lat: number; lng: number; iata: string | null; primary: boolean }> {
		const homes: Array<{ lat: number; lng: number; iata: string | null; primary: boolean }> = [];
		if (homeLatitude !== null && homeLongitude !== null) {
			homes.push({ lat: homeLatitude, lng: homeLongitude, iata: null, primary: true });
		}
		for (const a of additionalHomeAirports) {
			homes.push({ lat: a.latitude, lng: a.longitude, iata: a.iata, primary: false });
		}
		return homes;
	}

	function syncHomeLayers(): void {
		if (!L || !mapInstance) return;
		clearHomeLayers();

		const homes = getHomes();
		const radiusKm = unit === 'km' ? driveableRadius : driveableRadius * 1.60934;
		const homeIcon = L.divIcon({
			html: '<div style="font-size:24px;text-align:center;line-height:1">🏠</div>',
			iconSize: [30, 30],
			iconAnchor: [15, 15],
			className: ''
		});

		for (const h of homes) {
			const popupHtml = h.primary
				? '<strong style="font-family:monospace">HOME BASE</strong>'
				: `<strong style="font-family:monospace">ALSO SEARCHING${h.iata ? ' — ' + esc(h.iata) : ''}</strong>`;
			const marker = L.marker([h.lat, h.lng], { icon: homeIcon })
				.addTo(mapInstance)
				.bindPopup(popupHtml);
			marker
				.getElement()
				?.setAttribute('aria-label', h.primary ? 'Home base' : `Also searching — ${h.iata ?? ''}`);
			homeMarkers.push(marker);

			const circle = L.circle([h.lat, h.lng], {
				radius: radiusKm * 1000,
				color: '#22c55e',
				fillColor: '#22c55e',
				fillOpacity: 0.06,
				weight: 1,
				dashArray: '6 4'
			}).addTo(mapInstance);
			radiusCircles.push(circle);
		}
	}

	function rebuildClusterIndex(forceFitBounds: boolean): void {
		if (!L || !mapInstance || !markersLayer) return;

		let reopenCompId: string | null = null;
		for (const [key, marker] of Object.entries(activeMarkers)) {
			if (key.startsWith('comp:') && marker.isPopupOpen()) {
				reopenCompId = key.slice(5);
				break;
			}
		}

		clearActiveClusterMarkers();

		compLookup = Object.create(null);
		const features: PointFeature<CompPointProps>[] = [];
		const bounds: Leaflet.LatLngExpression[] = [];

		for (const h of getHomes()) {
			bounds.push([h.lat, h.lng]);
		}

		for (const comp of competitions) {
			compLookup[comp.id] = comp;
			if (!Number.isFinite(comp.latitude_degrees) || !Number.isFinite(comp.longitude_degrees)) {
				continue;
			}

			bounds.push([comp.latitude_degrees, comp.longitude_degrees]);

			const dist = distances.get(comp.id) ?? null;
			const isDriveable = dist !== null && dist <= driveableRadius;
			const hasFlight = !!flights.get(comp.id)?.primary;
			const regStatus = getRegistrationStatus(comp);
			const isCancelled = comp.cancelled_at !== null;
			const isOpen = !isCancelled && (regStatus === 'open' || regStatus === 'on-the-spot');
			const hasWaitlist = !isCancelled && regStatus === 'waitlist';

			features.push({
				type: 'Feature',
				properties: {
					comp,
					isOpen,
					hasWaitlist,
					isDriveable,
					hasFlight
				},
				geometry: {
					type: 'Point',
					coordinates: [comp.longitude_degrees, comp.latitude_degrees]
				}
			});
		}

		superclusterIndex = new Supercluster<CompPointProps, ClusterAggregateProps>({
			radius: CLUSTER_RADIUS,
			maxZoom: CLUSTER_MAX_ZOOM,
			map: (props) => ({
				openCount: props.isOpen ? 1 : 0,
				waitlistCount: props.hasWaitlist ? 1 : 0,
				driveableCount: props.isDriveable ? 1 : 0,
				flightCount: props.hasFlight ? 1 : 0
			}),
			reduce: (accumulated, props) => {
				accumulated.openCount += props.openCount;
				accumulated.waitlistCount += props.waitlistCount;
				accumulated.driveableCount += props.driveableCount;
				accumulated.flightCount += props.flightCount;
			}
		}).load(features);

		const boundsKey = [
			homeLatitude ?? '',
			homeLongitude ?? '',
			...additionalHomeAirports.map((a) => `${a.iata}:${a.latitude},${a.longitude}`),
			...competitions.map((c) => `${c.id}:${c.latitude_degrees},${c.longitude_degrees}`)
		].join('|');

		if ((forceFitBounds || boundsKey !== lastBoundsKey) && bounds.length > 0) {
			lastBoundsKey = boundsKey;
			mapInstance.fitBounds(L.latLngBounds(bounds), {
				padding: [30, 30],
				maxZoom: 12
			});
		} else {
			lastBoundsKey = boundsKey;
		}

		renderClusters();

		if (reopenCompId) {
			activeMarkers[`comp:${reopenCompId}`]?.openPopup();
		}
	}

	function renderClusters(): void {
		if (!L || !mapInstance || !markersLayer || !superclusterIndex) return;

		const mapBounds = mapInstance.getBounds();
		const bbox: BBox = [
			mapBounds.getWest(),
			mapBounds.getSouth(),
			mapBounds.getEast(),
			mapBounds.getNorth()
		];
		const zoom = Math.round(mapInstance.getZoom());
		const visible = superclusterIndex.getClusters(bbox, zoom);

		onScreen.clear();
		// Past the last cluster zoom this gives every pin, also the ones inside a cluster
		for (const feature of superclusterIndex.getClusters(bbox, CLUSTER_MAX_ZOOM + 1)) {
			if (!isClusterFeature(feature)) onScreen.add(feature.properties.comp.id);
		}

		const nextKeys: Record<string, true> = Object.create(null);

		for (const feature of visible) {
			const key = isClusterFeature(feature)
				? `cluster:${feature.properties.cluster_id}`
				: `comp:${feature.properties.comp.id}`;
			nextKeys[key] = true;
		}

		// Remove markers that are no longer visible (keeping existing ones intact so open popups stay open)
		for (const key of Object.keys(activeMarkers)) {
			if (!nextKeys[key]) {
				activeCleanups[key]?.();
				delete activeCleanups[key];
				markersLayer.removeLayer(activeMarkers[key]);
				delete activeMarkers[key];
			}
		}

		// Add newly visible cluster/competition markers
		for (const feature of visible) {
			if (isClusterFeature(feature)) {
				const props = feature.properties;
				const clusterId = props.cluster_id;
				const key = `cluster:${clusterId}`;
				if (activeMarkers[key]) continue;

				const [lng, lat] = feature.geometry.coordinates;
				const { html, size } = clusterIconSpec(
					props.point_count,
					props.point_count_abbreviated,
					props
				);
				const icon = L.divIcon({
					html,
					iconSize: [size, size],
					iconAnchor: [size / 2, size / 2],
					className: ''
				});

				const marker = L.marker([lat, lng], { icon }).addTo(markersLayer);
				marker
					.getElement()
					?.setAttribute(
						'aria-label',
						`${props.point_count} competitions in cluster${props.openCount > 0 ? `, ${props.openCount} open` : ''}`
					);

				const cleanupPopup = attachPopupHandlers(marker);
				const onClick = () => {
					if (!mapInstance || !superclusterIndex) return;
					const currentZoom = Math.round(mapInstance.getZoom());
					const maxMapZoom = mapInstance.getMaxZoom();
					const expansionZoom = superclusterIndex.getClusterExpansionZoom(clusterId);
					const targetZoom = Math.min(expansionZoom, maxMapZoom);
					const leaves = superclusterIndex.getLeaves(clusterId, Infinity);

					const allSameCoords =
						leaves.length > 1 &&
						leaves.every((leaf) => {
							const [lx, ly] = leaf.geometry.coordinates;
							const [fx, fy] = leaves[0].geometry.coordinates;
							return Math.abs(lx - fx) < 1e-4 && Math.abs(ly - fy) < 1e-4;
						});

					if (allSameCoords || currentZoom >= maxMapZoom || targetZoom <= currentZoom) {
						const popupHtml = buildClusterPopupHtml(leaves);
						if (marker.getPopup()) {
							marker.setPopupContent(popupHtml);
						} else {
							marker.bindPopup(popupHtml, { maxWidth: 320 });
						}
						marker.openPopup();
					} else {
						mapInstance.setView([lat, lng], targetZoom, { animate: true });
					}
				};

				marker.on('click', onClick);
				activeMarkers[key] = marker;
				activeCleanups[key] = () => {
					marker.off('click', onClick);
					cleanupPopup();
				};
			} else {
				const { comp, isDriveable, hasFlight } = feature.properties;
				const key = `comp:${comp.id}`;
				if (activeMarkers[key]) continue;

				let color: string;
				let shape: MarkerShape;
				if (colorMode === 'status') {
					const status = getRegistrationStatus(comp);
					color = getStatusHex(status, comp.cancelled_at !== null).color;
					shape = statusShape(status, comp.cancelled_at !== null);
				} else {
					color = '#94a3b8';
					if (isDriveable) color = '#22c55e';
					else if (hasFlight) color = '#38bdf8';
					shape = travelShape(isDriveable, hasFlight);
				}

				const icon = L.divIcon({
					html: markerSvg(color, shape),
					iconSize: [20, 20],
					iconAnchor: [10, 10],
					className: ''
				});
				const marker = L.marker([comp.latitude_degrees, comp.longitude_degrees], { icon }).addTo(
					markersLayer
				);
				marker.getElement()?.setAttribute('aria-label', comp.name);
				marker.bindPopup(buildSinglePopupHtml(comp));

				activeMarkers[key] = marker;
				activeCleanups[key] = attachPopupHandlers(marker);
			}
		}
	}
</script>

<div class="relative">
	<!-- Color mode toggle -->
	<div class="mb-2 flex items-center gap-1 font-mono text-[10px] tracking-wider">
		<span class="mr-1 text-airline-slate-light uppercase">Color by:</span>
		<button
			aria-pressed={colorMode === 'status'}
			onclick={() => (colorMode = 'status')}
			class="rounded-full px-3 py-1 transition-colors {colorMode === 'status'
				? 'bg-airline-amber text-airline-midnight'
				: 'bg-airline-navy text-airline-slate-light hover:bg-airline-slate/20'}">STATUS</button
		>
		<button
			aria-pressed={colorMode === 'travel'}
			onclick={() => (colorMode = 'travel')}
			class="rounded-full px-3 py-1 transition-colors {colorMode === 'travel'
				? 'bg-airline-amber text-airline-midnight'
				: 'bg-airline-navy text-airline-slate-light hover:bg-airline-slate/20'}">TRAVEL</button
		>
	</div>

	<div
		bind:this={mapContainer}
		role="region"
		aria-label="Competition map"
		class="h-[300px] w-full overflow-hidden rounded-xl border border-airline-slate/30 shadow-lg sm:h-[400px] md:h-[500px]"
	></div>

	<!-- Legend overlay -->
	<div
		class="absolute bottom-3 left-3 z-[1000] rounded-lg bg-airline-midnight/90 px-3 py-2 font-mono text-[9px] tracking-wider text-white backdrop-blur-sm"
	>
		<!-- markerSvg() returns fully-controlled, hard-coded SVG with no user input;
			 the only dynamic values are the color string and shape enum, both from
			 literal call sites below. Safe to render as raw HTML. -->
		{#if colorMode === 'status'}
			<div class="mb-1 text-airline-slate-light uppercase">Registration</div>
			<div class="flex flex-col gap-0.5">
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#22c55e', 'circle')} BOARDING
				</div>
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#eab308', 'circle')} STANDBY
				</div>
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#f59e0b', 'diamond')} WAITLIST
				</div>
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#94a3b8', 'square')} GATE CLOSED
				</div>
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#ef4444', 'x')} CANCELLED
				</div>
			</div>
		{:else}
			<div class="mb-1 text-airline-slate-light uppercase">Travel Data</div>
			<div class="flex flex-col gap-0.5">
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#22c55e', 'circle')} Driveable
				</div>
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#38bdf8', 'diamond')} Flight found
				</div>
				<div class="flex items-center gap-1.5">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html markerSvg('#94a3b8', 'ring')} No data yet
				</div>
			</div>
		{/if}
	</div>
</div>
